import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { FastifyInstance } from "fastify";

/**
 * The media library: upload, list, detail, usages, deletion, the focal point
 * and the editor's inline upload (M30 T30.37, issue #606).
 *
 * The endpoints least like the rest of the surface — multipart in, an image
 * pipeline in the middle, an object store on the other side — so the things
 * that go wrong here are not the things that go wrong elsewhere, and two of
 * them did:
 *
 *   · #923 — a genuine image TRUNCATED to a third of its bytes passes the
 *     content sniff and the dimension guard, gets its original written to
 *     storage, and then throws inside the first rendition's encoder. A 500, no
 *     row, and an object nothing can ever find — the orphan report counts asset
 *     ROWS and says so in its own `definition` field.
 *   · #924 — above the outer ceiling the multipart parser aborts first, which
 *     is correct, and answered with its own untranslated English string under a
 *     400's error code on a 413 that the route did not declare. **Repaired in
 *     W7.7**: the abort stays where it is and only the answer changed — 413
 *     `MEDIA_TOO_LARGE`, a translated message naming the policy's own ceiling,
 *     and 413 declared. S6 asserts the repair, and asserts the per-kind 422
 *     beside it so a fix that swallowed the inner refusal would redden.
 *
 * #923 is skipped with a link; #924's scenario now asserts the repair. AC 3 by
 * contrast holds all the way to the public page and is asserted there rather
 * than at the 204.
 *
 * The storage driver is faked at `s3-storage.js` and BOTH accessors are
 * replaced. `storageForTarget(null)` calls the module's own `getMediaStorage`
 * binding, which a module mock does not intercept — so overriding only
 * `getMediaStorage` stubs nothing, silently, and the route reaches the real
 * driver. That is the same trap `media-upload-grant.test.ts` documents.
 *
 * Owned elsewhere and referenced rather than repeated:
 *   · test/endpoint/admin/media-orphans.test.ts — the orphan report, entire;
 *   · test/integration/media-focal-point.test.ts — which renditions a hotspot
 *     rebuilds, and that the original is never one of them;
 *   · test/integration/media-documents.test.ts — the document policy and the
 *     forced-attachment proxy.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { createHash } = await import("node:crypto");
  const fake = {
    put: async ({ body, key }: { body: Buffer; contentType?: string; key?: string }) => {
      const at = key ?? `media/${createHash("sha256").update(body).digest("hex")}`;
      objects.set(at, body);
      return at;
    },
    putStream: async ({ body, key }: { body: NodeJS.ReadableStream; key: string }) => {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk as Buffer));
      objects.set(key, Buffer.concat(chunks));
      return key;
    },
    getObject: async (key: string) => {
      const bytes = objects.get(key);
      if (!bytes) {
        const error = new Error("NoSuchKey");
        error.name = "NoSuchKey";
        throw error;
      }
      const { Readable } = await import("node:stream");
      return { body: Readable.from(bytes), contentLength: bytes.length };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `https://bucket.test/${key}`,
    headObject: async (key: string) =>
      objects.has(key) ? { contentLength: objects.get(key)!.length } : null,
    createUploadGrant: () =>
      Promise.reject(new Error("createUploadGrant is not part of this path")),
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { toAssetDto } = await import("../../../src/models/media/media-view.js");
// The catalogues themselves rather than a copy of their strings: a scenario that
// asserted the English sentence would stay green against a catalogue that
// returned English for every locale, which is half of what #924 reported.
const { enUploadPolicy: enUpload } = await import("../../../src/i18n/messages/en/upload-policy.js");
const { faUploadPolicy: faUpload } = await import("../../../src/i18n/messages/fa/upload-policy.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  objects.clear();
});

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };

type Headers = Record<string, string | undefined>;
type Row = Record<string, unknown>;

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const put = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "PUT", url, headers, payload });
const del = (headers: Headers, url: string) => app.inject({ method: "DELETE", url, headers });

/** An admin whose capability set cannot reach the media library at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["content:manage"]);
  return { cookie: admin.cookie };
}

/** A real PNG of the given size — the pipeline sniffs the bytes, so it must be one. */
function png(width = 80, height = 60): Promise<Buffer> {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="#c8102e"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
);

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----qc" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, buffer, tail]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const upload = (headers: Headers, file: ReturnType<typeof multipart>, url = "/admin/media") =>
  app.inject({
    method: "POST",
    url,
    headers: { ...headers, ...file.headers },
    payload: file.payload,
  });

/** Upload a PNG and hand back its asset id, failing loudly if the upload did not. */
async function anImage(H: Headers, width = 80, height = 60): Promise<Row & { id: string }> {
  const res = await upload(
    H,
    multipart(`i-${unique()}.png`, "image/png", await png(width, height)),
  );
  expect(res.statusCode, `upload failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().asset;
}

/**
 * A routable content type with one IMAGE field, and a published entry holding
 * `assetId` in it. The entry's JSON is not a foreign key, which is the whole
 * point of AC 3: the guarantee is made by the resolver, not by the database.
 */
async function entryHolding(H: Headers, assetId: string) {
  const type = (
    await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: `gal${unique()}`, name: "Gallery", kind: "COLLECTION", isRoutable: true },
    })
  ).json().contentType;
  const field = (
    await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: H,
      payload: { key: `hero${unique()}`, label: "Hero", type: "IMAGE" },
    })
  ).json().field;
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/admin/content-types/${type.id}/fields`,
        headers: H,
        payload: { fieldId: field.id },
      })
    ).statusCode,
  ).toBe(200);
  const slug = `e-${unique()}`;
  const entry = (
    await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: H,
      payload: {
        contentTypeId: type.id,
        title: "One",
        slug,
        data: { [field.key as string]: assetId },
      },
    })
  ).json().entry;
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/admin/entries/${entry.id}/publish`,
        headers: H,
        payload: {},
      })
    ).statusCode,
  ).toBe(200);
  return {
    typeKey: type.key as string,
    slug,
    entryId: entry.id as string,
    fieldKey: field.key as string,
  };
}

const publicPage = (typeKey: string, slug: string) =>
  app.inject({ method: "GET", url: `/content/${typeKey}/${slug}` });

/** Lower one kind's cap while leaving the OUTER ceiling high — see the document. */
async function capImagesAt(bytes: number) {
  await prisma.uploadPolicy.updateMany({
    where: { key: "default" },
    data: { kindMaxBytes: { IMAGE: bytes, SVG: bytes, VIDEO: 209_715_200 } },
  });
}

/** Nothing in the serialised body, and nothing in the DTO the mapper builds. */
function expectNoStorageLeak(body: unknown, label: string) {
  const serialised = JSON.stringify(body);
  for (const needle of ["storageKey", "storage_key", "bucket.test", "checksum", "uploadPolicyId"]) {
    expect(serialised, `${label} leaked ${needle}`).not.toContain(needle);
  }
}

// ---------------------------------------------------------------------------

describe("POST /admin/media/ — an upload, decided by its bytes", () => {
  it("S1/S2 stores an image with its renditions, and an SVG with none", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const res = await upload(H, multipart("photo.png", "image/png", await png(80, 60)));
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const asset = res.json().asset;
    await expectPersisted(
      "asset",
      { id: asset.id },
      {
        kind: "IMAGE",
        mimeType: "image/png",
        originalName: "photo.png",
        width: 80,
        height: 60,
      },
    );
    expect(Object.keys(asset.variants).sort()).toEqual([
      "card",
      "full",
      "large",
      "medium",
      "small",
      "thumb",
      "webp",
    ]);
    // The original plus one object per rendition — a pipeline that derived the
    // urls without writing them would leave the body looking identical.
    expect(objects.size, "the original and its seven sizes").toBe(8);
    for (const variant of Object.values(asset.variants) as { url: string }[]) {
      expect(variant.url).toContain(`/media/${asset.id}/`);
    }

    const svg = await upload(H, multipart("icon.svg", "image/svg+xml", SVG_BYTES));
    expect(svg.statusCode, svg.body.slice(0, 200)).toBe(201);
    expect(svg.json().asset).toMatchObject({
      kind: "SVG",
      mimeType: "image/svg+xml",
      variants: {},
    });
    await expectPersisted("asset", { id: svg.json().asset.id }, { kind: "SVG" });
    expect(svg.json().asset.width).toBeNull();
  });

  it("S3 #923 — a truncated image is refused, and leaves nothing in storage", async () => {
    // The magic bytes are real so the sniff passes; the IHDR is intact so
    // sharp's metadata() passes; the original used to be written HERE; the first
    // rendition's encoder then threw. 500, no row, and one object the orphan
    // report is defined not to see — it counts asset rows with no record, never
    // storage objects with no asset row, so the residue was invisible and
    // permanent and every retry added a copy.
    //
    // The original is written last now, after every rendition has decoded, and
    // the decode failure is a 422 of its own — `media.image_undecodable`, told
    // apart from `upload.content_mismatch` because the remedies differ: send it
    // again, rather than convert it.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const whole = await png(120, 90);
    const truncated = whole.subarray(0, Math.floor(whole.length / 3));

    const res = await upload(H, multipart("half.png", "image/png", truncated));
    expectError(res, 422, "MEDIA_UNSUPPORTED");
    await expectRowCount("asset", {}, 0);
    expect([...objects.keys()], "a rejected upload must leave nothing behind").toEqual([]);

    // 🔴 And the message tells the two apart. Without this the scenario passes
    // against a pipeline that answers the sniffer's "these bytes are not that
    // type" for a file whose bytes ARE that type and merely stop early — which
    // sends the operator off to convert a file that only needed re-sending.
    expect(res.json().error.message).toMatch(/incomplete/i);
    expect(res.json().error.message).not.toMatch(/do not match/i);
  });

  it("S4 believes the bytes and never the declared type", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const notAnImage = await upload(
      H,
      multipart("g.png", "image/png", Buffer.from("this is not an image, not even slightly")),
    );
    expectError(notAnImage, 422, "MEDIA_UNSUPPORTED");

    const misdeclared = await upload(H, multipart("a.pdf", "application/pdf", await png(40, 30)));
    expectError(misdeclared, 422, "MEDIA_UNSUPPORTED");

    await expectRowCount("asset", {}, 0);
    expect(objects.size).toBe(0);
  });

  it("S5 refuses over the per-KIND cap with the policy's own message", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    // Only the IMAGE cap is lowered. Lowering every cap would drop the OUTER
    // ceiling — max(maxBytes, ...kindMaxBytes) — and the multipart parser would
    // answer first, which is a different endpoint's behaviour (#924, S6).
    await capImagesAt(100);

    const res = await upload(H, multipart("big.png", "image/png", await png(120, 90)));
    expectError(res, 422, "MEDIA_TOO_LARGE");
    await expectRowCount("asset", {}, 0);
    expect(objects.size, "nothing is written for a file that was refused").toBe(0);
  });

  it("S6 answers the outer ceiling in the house envelope, in both languages (#924)", async () => {
    // issue #924
    //
    // 🔴 This scenario used to assert the defect: `expect(code).toBe(
    // "BAD_REQUEST")` with the comment "a 400's code on a 413", plus the
    // parser's own untranslated English string, and 413 undeclared on the route.
    // It asserts the repair now, and asserts the two halves the repair could
    // each have got wrong on its own.
    //
    // Aborting at the parser stays: refusing before the file is buffered is the
    // whole point of a ceiling, and nothing here reads the bytes to measure
    // them. Only the answer changed.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    // A whole megabyte, so the sentence this scenario reads is the `{mb}` one
    // and the assertion stays about the ENVELOPE — the translated body, the
    // content-language header, the declared 413 — rather than about the figure.
    // The figure is #1026's, asserted at four policy sizes in
    // `upload-policy-endpoints.test.ts`: the unit is chosen from the value now,
    // so a 400 KB policy says "400 KB" where it used to say "0 MB", and a
    // 1.5 MB one says "1.5 MB" where it used to claim "2 MB".
    const CEILING = 1024 * 1024;
    await prisma.uploadPolicy.updateMany({
      where: { key: "default" },
      data: { maxBytes: CEILING, kindMaxBytes: { IMAGE: CEILING, SVG: CEILING, VIDEO: CEILING } },
    });
    // Not a real image, deliberately. The parser aborts on the byte count before
    // anything sniffs the bytes — a PNG here would assert the same thing more
    // slowly and would hide which guard actually answered.
    const over = multipart("big.png", "image/png", Buffer.alloc(CEILING + 200_000, 0x41));
    const named = (template: string) => template.replace("{mb}", "1");

    const fa = await upload({ ...H, "accept-language": "fa" }, over);
    const faEnvelope = expectError(fa, 413, "MEDIA_TOO_LARGE");
    expect(fa.headers["content-language"]).toBe("fa");
    // AC 3 — the number is the POLICY's ceiling, not the plugin's 200 MB. The
    // parser's abort carries nothing but a code, so the controller records what
    // it narrowed the limit to; a message naming 200 MB on a policy capped at 1
    // would be worse than one naming no number at all.
    expect(faEnvelope.message).toBe(named(faUpload["upload.over_request_ceiling"]!));

    const en = await upload({ ...H, "accept-language": "en" }, over);
    const enEnvelope = expectError(en, 413, "MEDIA_TOO_LARGE");
    expect(enEnvelope.message).toBe(named(enUpload["upload.over_request_ceiling"]!));
    // The catalogues themselves, and asserted to differ: a catalogue returning
    // English for every locale satisfies every other assertion in this block,
    // and an untranslated English string is exactly what #924 was about.
    expect(faEnvelope.message).not.toBe(enEnvelope.message);

    await expectRowCount("asset", {}, 0);
    expect(objects.size, "nothing is written for a file refused at the parser").toBe(0);

    // AC 4 — the INNER refusal, unchanged, in the same scenario. The outer fix
    // runs in the error handler and the inner one in the media service, and a
    // repair that moved the ceiling check earlier would swallow the per-kind
    // 422 while leaving every assertion above green. They differ in status and
    // in message key, which is the pair worth pinning: 413 is "larger than a
    // request may carry", 422 is "larger than this KIND is allowed".
    await capImagesAt(100);
    const inner = await upload(H, multipart("small.png", "image/png", await png(120, 90)));
    const innerEnvelope = expectError(inner, 422, "MEDIA_TOO_LARGE");
    expect(innerEnvelope.message).not.toBe(enEnvelope.message);
    await expectRowCount("asset", {}, 0);
  });

  it("S7 dedupes identical bytes to one row and one set of objects", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const bytes = await png(64, 48);

    const first = await upload(H, multipart("one.png", "image/png", bytes));
    const objectsAfterFirst = objects.size;
    const second = await upload(H, multipart("two.png", "image/png", bytes));

    expect(second.statusCode).toBe(201);
    expect(second.json().asset.id).toBe(first.json().asset.id);
    await expectRowCount("asset", {}, 1);
    expect(objects.size).toBe(objectsAfterFirst);
  });

  it("S8 🔒 leaks no storage key — on the wire and in the DTO the mapper builds", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const res = await upload(H, multipart("photo.png", "image/png", await png(40, 30)));

    expectNoPii(res.json());
    expectNoStorageLeak(res.json(), "the upload response");

    // The response schema strips what it does not model, so the body alone
    // proves the SCHEMA is right and says nothing about the mapper. A mapper
    // that started returning the key would leave the assertion above green.
    const row = await prisma.asset.findFirstOrThrow({ where: { id: res.json().asset.id } });
    expect(row.storageKey, "the fixture must have a key to leak").toBeTruthy();
    expectNoStorageLeak(
      toAssetDto({ ...row, poster: null }, "http://localhost:4000"),
      "the asset DTO",
    );
  });

  it("S9/S10/S11 is closed to everyone but a media admin, and refuses an empty request", async () => {
    const { cookie } = await asAdmin(app);
    const file = multipart("photo.png", "image/png", await png(40, 30));

    expectError(await upload({}, file), 401);
    expectError(await upload(GARBAGE, file), 401);
    expectError(await upload(await otherAdmin(), file), 403);
    await expectRowCount("asset", {}, 0);

    const empty = await app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie, "content-type": "multipart/form-data; boundary=----none" },
      payload: Buffer.from("------none--\r\n"),
    });
    expect(empty.statusCode, empty.body.slice(0, 200)).toBeGreaterThanOrEqual(400);
    expect(empty.statusCode).toBeLessThan(500);
    await expectRowCount("asset", {}, 0);
  });
});

describe("GET /admin/media/ — the pictures nobody has described (#222)", () => {
  it("🔴 S16 keeps the pictures with no alt text in the default language, and nothing else", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const make = async (name: string, kind: "IMAGE" | "SVG" | "VIDEO", altText: object) => {
      const { id } = await prisma.asset.create({
        data: {
          kind,
          storageKey: `media/${unique()}`,
          mimeType: "image/png",
          sizeBytes: 4,
          originalName: name,
          checksum: `sum-${unique()}`,
          altText,
        },
      });
      return id;
    };
    await make("described", "IMAGE", { en: "A red door" });
    const bare = await make("bare", "IMAGE", {});
    const elsewhere = await make("elsewhere", "IMAGE", { fa: "در" });
    const blank = await make("blank", "SVG", { en: "" });
    await make("film", "VIDEO", {});

    const names = async (query: string) => {
      const body = (await get(H, `/admin/media?${query}`)).json();
      expect(body.total).toBe(body.assets.length);
      return (body.assets as { id: string }[]).map((asset) => asset.id).sort();
    };
    expect(await names("missingAltText=true")).toEqual([bare, elsewhere, blank].sort());
    expect(await names("missingAltText=true&kind=SVG")).toEqual([blank]);
    // Beside a search, which is an OR of its own.
    expect(await names("missingAltText=true&q=bare")).toEqual([bare]);
    expect(await names("missingAltText=true&q=described")).toEqual([]);
  });
});

describe("POST /admin/media/editor — the same pipeline, a link for an answer", () => {
  it("S1/S2/S6 answers 200 with an embeddable proxy url, and dedupes", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const res = await upload(
      H,
      multipart("in-body.png", "image/png", await png(70, 50)),
      "/admin/media/editor",
    );
    // 200, not 201: an editor is asking what to embed, not managing a resource.
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["assetId", "isPrivate", "kind", "url"]);
    expect(body.kind).toBe("IMAGE");
    expect(body.url).toContain(`http://localhost:4000/media/${body.assetId}/webp/`);
    await expectPersisted(
      "asset",
      { id: body.assetId },
      { kind: "IMAGE", originalName: "in-body.png" },
    );

    const svg = await upload(
      H,
      multipart("i.svg", "image/svg+xml", SVG_BYTES),
      "/admin/media/editor",
    );
    expect(svg.statusCode).toBe(200);
    expect(svg.json().kind).toBe("SVG");
    // No WebP rendition exists for an SVG, so the url has no variant suffix.
    expect(svg.json().url).toBe(`http://localhost:4000/media/${svg.json().assetId}`);

    const again = await upload(
      H,
      multipart("copy.png", "image/png", await png(70, 50)),
      "/admin/media/editor",
    );
    expect(again.json().assetId).toBe(body.assetId);
    await expectRowCount("asset", { kind: "IMAGE" }, 1);
  });

  it("S3 reaches the same policy — the declared type is not believed here either", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const res = await upload(
      H,
      multipart("g.png", "image/png", Buffer.from("still not an image")),
      "/admin/media/editor",
    );
    expectError(res, 422, "MEDIA_UNSUPPORTED");
    await expectRowCount("asset", {}, 0);
  });

  it("S4 #923 — the editor route answers the truncated image the same way", async () => {
    // The second door on one pipeline. A repair that landed on `POST /admin/media`
    // and not here would be wave 4's recurring finding again.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const whole = await png(120, 90);
    const res = await upload(
      H,
      multipart("half.png", "image/png", whole.subarray(0, Math.floor(whole.length / 3))),
      "/admin/media/editor",
    );
    expectError(res, 422, "MEDIA_UNSUPPORTED");
    expect([...objects.keys()]).toEqual([]);
  });

  it("S5/S7/S8 keeps the answer to three fields, and the surface closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const file = multipart("photo.png", "image/png", await png(40, 30));

    expectError(await upload({}, file, "/admin/media/editor"), 401);
    expectError(await upload(GARBAGE, file, "/admin/media/editor"), 401);
    expectError(await upload(await otherAdmin(), file, "/admin/media/editor"), 403);
    await expectRowCount("asset", {}, 0);

    const res = await upload(H, file, "/admin/media/editor");
    expectNoPii(res.json());
    expectNoStorageLeak(res.json(), "the editor response");
  });
});

describe("GET /admin/media/ — the library", () => {
  it("S1/S2/S3/S4 pages, filters by kind, and answers an empty instance with a 200", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const empty = await get(H, "/admin/media");
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ assets: [], total: 0 });

    const first = await anImage(H, 80, 60);
    const second = await anImage(H, 81, 61);
    const svg = (await upload(H, multipart("i.svg", "image/svg+xml", SVG_BYTES))).json().asset;

    const all = await get(H, "/admin/media");
    expect(all.json().total).toBe(3);
    // Newest first is the contract's default sort, not an accident of insertion.
    expect(all.json().assets[0].id).toBe(svg.id);
    expect(all.json().assets.map((a: { id: string }) => a.id)).toContain(first.id);

    const svgOnly = await get(H, "/admin/media?kind=SVG");
    expect(svgOnly.json().assets.map((a: { id: string }) => a.id)).toEqual([svg.id]);
    // `total` is the FILTERED count — a filter that narrowed the page and left
    // the total alone would page a caller into an empty second screen.
    expect(svgOnly.json().total).toBe(1);

    const page2 = await get(H, "/admin/media?page=2&pageSize=2");
    expect(page2.json().assets).toHaveLength(1);
    expect(page2.json().total).toBe(3);
    expect(second.id).toBeTruthy();
  });

  it("S5/S6/S7 sorts by the contract, refuses what it does not declare, and bounds by civil day", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = (await upload(H, multipart("aaa.png", "image/png", await png(80, 60)))).json().asset;
    const z = (await upload(H, multipart("zzz.png", "image/png", await png(81, 61)))).json().asset;

    const asc = await get(H, "/admin/media?sort=name");
    expect(asc.json().assets.map((x: { id: string }) => x.id)).toEqual([a.id, z.id]);
    const desc = await get(H, "/admin/media?sort=-name");
    expect(desc.json().assets.map((x: { id: string }) => x.id)).toEqual([z.id, a.id]);

    // Refused rather than ignored: a dropped sort returns a correct-looking
    // page in the wrong order and the caller cannot tell.
    expectValidationError(await get(H, "/admin/media?sort=checksum"), "sort");
    expectValidationError(await get(H, "/admin/media?order=asc"), "order");
    expectValidationError(await get(H, "/admin/media?kind=PDF"), "kind");

    const today = new Date().toISOString().slice(0, 10);
    expect((await get(H, `/admin/media?createdFrom=${today}`)).json().total).toBe(2);
    expect((await get(H, "/admin/media?createdFrom=2099-01-01")).json().total).toBe(0);
  });

  it("S8/S9/S10 leaks nothing per row, and is closed to everyone else", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await anImage(H);

    const res = await get(H, "/admin/media");
    expectNoPii(res.json());
    expectNoStorageLeak(res.json(), "the library list");

    expectError(await get({}, "/admin/media"), 401);
    expectError(await get(GARBAGE, "/admin/media"), 401);
    expectError(await get(await otherAdmin(), "/admin/media"), 403);
  });
});

describe("GET /admin/media/{id} — one asset", () => {
  it("S1/S2/S3 returns the shape, and keeps null distinguishable from the centre", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H, 80, 60);
    const svg = (await upload(H, multipart("i.svg", "image/svg+xml", SVG_BYTES))).json().asset;

    const detail = await get(H, `/admin/media/${image.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().asset).toMatchObject({
      kind: "IMAGE",
      mimeType: "image/png",
      width: 80,
      height: 60,
      focalPoint: null,
    });
    expect(Object.keys(detail.json().asset.variants).sort()).toEqual([
      "card",
      "full",
      "large",
      "medium",
      "small",
      "thumb",
      "webp",
    ]);

    const svgDetail = await get(H, `/admin/media/${svg.id}`);
    expect(svgDetail.json().asset).toMatchObject({ kind: "SVG", variants: {}, width: null });

    // Set a hotspot on one and leave the other alone: `null` means nobody
    // looked, `{0.5, 0.5}` means somebody said the middle was right, and the
    // read must not collapse them.
    expect(
      (await put(H, `/admin/media/${image.id}/focal-point`, { focalPoint: { x: 0.5, y: 0.5 } }))
        .statusCode,
    ).toBe(200);
    expect((await get(H, `/admin/media/${image.id}`)).json().asset.focalPoint).toEqual({
      x: 0.5,
      y: 0.5,
    });
    expect((await get(H, `/admin/media/${svg.id}`)).json().asset.focalPoint).toBeNull();
  });

  it("S4/S5/S6/S7 404s for a stranger's id, leaks nothing, and is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);

    expectError(await get(H, `/admin/media/${MISSING}`), 404);

    const res = await get(H, `/admin/media/${image.id}`);
    expectNoPii(res.json());
    expectNoStorageLeak(res.json(), "the asset detail");
    const row = await prisma.asset.findFirstOrThrow({ where: { id: image.id } });
    expectNoStorageLeak(
      toAssetDto({ ...row, poster: null }, "http://localhost:4000"),
      "the asset DTO",
    );

    expectError(await get({}, `/admin/media/${image.id}`), 401);
    expectError(await get(GARBAGE, `/admin/media/${image.id}`), 401);
    expectError(await get(await otherAdmin(), `/admin/media/${image.id}`), 403);
  });
});

describe("GET /admin/media/{id}/usages — what will break", () => {
  it("S1/S2/S3 names the place, and agrees with the number the delete refuses on", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);

    const before = await get(H, `/admin/media/${image.id}/usages`);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toEqual({ usages: [], total: 0 });

    const { entryId, fieldKey } = await entryHolding(H, image.id);
    const after = await get(H, `/admin/media/${image.id}/usages`);
    expect(after.json().total).toBe(1);
    expect(after.json().usages[0]).toMatchObject({
      ownerType: "entry",
      ownerId: entryId,
      group: fieldKey,
    });

    // The refusal and the explanation are counted from the same index. Two
    // counts from two queries drifting apart is how "it says it is used but
    // shows nothing" happens.
    const refused = await del(H, `/admin/media/${image.id}`);
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toContain(String(after.json().total));
  });

  it("S5/S6/S7/S8 404s for nothing, leaks nothing, and is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);
    await entryHolding(H, image.id);

    expectError(await get(H, `/admin/media/${MISSING}/usages`), 404);

    const res = await get(H, `/admin/media/${image.id}/usages`);
    expectNoPii(res.json());
    expectNoStorageLeak(res.json(), "the usages list");

    expectError(await get({}, `/admin/media/${image.id}/usages`), 401);
    expectError(await get(GARBAGE, `/admin/media/${image.id}/usages`), 401);
    expectError(await get(await otherAdmin(), `/admin/media/${image.id}/usages`), 403);
  });
});

describe("DELETE /admin/media/{id} — refused while it is used, forced with a record", () => {
  it("S1/S5 removes an unused asset and every object it owns, then 404s", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);
    expect(objects.size, "the original and its seven sizes").toBe(8);

    expect((await del(H, `/admin/media/${image.id}`)).statusCode).toBe(204);
    await expectGone("asset", { id: image.id });
    expect([...objects.keys()], "the original and every rendition").toEqual([]);

    expectError(await del(H, `/admin/media/${image.id}`), 404);
    expectError(await del(H, `/admin/media/${MISSING}`), 404);
  });

  it("S2/S3/S4 🔴 AC3 — refused while an entry holds it, forced with an audit, and the page renders null", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);
    const { typeKey, slug, fieldKey } = await entryHolding(H, image.id);

    const before = await publicPage(typeKey, slug);
    expect(before.statusCode).toBe(200);
    expect(before.json().fields[fieldKey]).toMatchObject({ id: image.id, kind: "IMAGE" });
    expect(before.json().fields[fieldKey].url).toContain(`/media/${image.id}/`);

    const refused = await del(H, `/admin/media/${image.id}`);
    expectError(refused, 409, "CONFLICT");
    await expectPersisted("asset", { id: image.id }, { kind: "IMAGE" });
    expect(objects.size, "a refused delete removes nothing").toBe(8);

    const { originalName } = await prisma.asset.findUniqueOrThrow({ where: { id: image.id } });
    expect((await del(H, `/admin/media/${image.id}?force=true`)).statusCode).toBe(204);
    await expectGone("asset", { id: image.id });
    await expectPersisted("auditLog", { targetId: image.id }, { action: "media.force_deleted" });
    // The operator's own delete from the library keeps the file's name: "who
    // deleted our logo" is what the entry is for.
    const forced = await prisma.auditLog.findFirstOrThrow({ where: { targetId: image.id } });
    expect(forced.metadata, "the operator's delete no longer names the file").toMatchObject({
      cause: "operator",
      originalName,
    });

    // The entry's JSON still holds the id — it is not a foreign key and nothing
    // rewrites it — so the guarantee is the RESOLVER's: a reference it cannot
    // resolve becomes null rather than a dead variant url.
    const after = await publicPage(typeKey, slug);
    expect(after.statusCode).toBe(200);
    expect(after.json().fields[fieldKey]).toBeNull();

    const proxy = await app.inject({ method: "GET", url: `/media/${image.id}/webp` });
    expectError(proxy, 404);
  });

  it("S6 🔴 keeps the bytes when another asset shares the object", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);
    const row = await prisma.asset.findFirstOrThrow({ where: { id: image.id } });

    // The same bytes under a SECOND policy — #739's shape: one object, two
    // rows, each with its own privacy and rendition set. Built directly because
    // the library upload always names the default policy.
    const otherPolicy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "form_file" } });
    const sibling = await prisma.asset.create({
      data: {
        kind: row.kind,
        storageKey: row.storageKey,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        originalName: "sibling.png",
        checksum: row.checksum,
        variants: row.variants ?? {},
        uploadPolicyId: otherPolicy.id,
        organizationId: row.organizationId,
      },
    });

    expect((await del(H, `/admin/media/${image.id}`)).statusCode).toBe(204);
    await expectGone("asset", { id: image.id });
    // Rare is not a property to delete somebody's files on: the object survives
    // because another row still points at it.
    await expectPersisted("asset", { id: sibling.id }, { storageKey: row.storageKey });
    expect(objects.has(row.storageKey), "the shared original must survive").toBe(true);
  });

  it("S7/S8 is closed to everyone but a media admin", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);

    expectError(await del({}, `/admin/media/${image.id}`), 401);
    expectError(await del(GARBAGE, `/admin/media/${image.id}`), 401);
    expectError(await del(await otherAdmin(), `/admin/media/${image.id}`), 403);
    await expectPersisted("asset", { id: image.id }, { kind: "IMAGE" });
    expect(objects.size, "the original and its seven sizes").toBe(8);
  });
});

describe("PUT /admin/media/{id}/focal-point — a hotspot, as fractions", () => {
  it("S1/S2/S3 round-trips both axes and clears to null rather than to the centre", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H, 120, 90);
    const url = `/admin/media/${image.id}/focal-point`;

    const res = await put(H, url, { focalPoint: { x: 0.25, y: 0.75 } });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().asset.focalPoint).toEqual({ x: 0.25, y: 0.75 });
    const row = await prisma.asset.findFirstOrThrow({ where: { id: image.id } });
    expect(Number(row.focalX)).toBeCloseTo(0.25, 6);
    expect(Number(row.focalY)).toBeCloseTo(0.75, 6);

    expect((await put(H, url, { focalPoint: { x: 0.25, y: 0.75 } })).statusCode).toBe(200);
    expect((await get(H, `/admin/media/${image.id}`)).json().asset.focalPoint).toEqual({
      x: 0.25,
      y: 0.75,
    });

    expect((await put(H, url, { focalPoint: null })).statusCode).toBe(200);
    const cleared = await prisma.asset.findFirstOrThrow({ where: { id: image.id } });
    expect(cleared.focalX, "cleared is nobody having looked, not the middle").toBeNull();
    expect((await get(H, `/admin/media/${image.id}`)).json().asset.focalPoint).toBeNull();
  });

  it("S4/S5/S6 refuses an out-of-range axis, half a hotspot, and an asset with no renditions", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);
    const url = `/admin/media/${image.id}/focal-point`;
    expect((await put(H, url, { focalPoint: { x: 0.4, y: 0.4 } })).statusCode).toBe(200);

    // Named per AXIS, not per object: "focalPoint is wrong" would not tell an
    // editor which handle they dragged out of the frame.
    expectValidationError(await put(H, url, { focalPoint: { x: 1.5, y: 0.5 } }), "focalPoint.x");
    expectValidationError(await put(H, url, { focalPoint: { x: 0.5, y: -0.1 } }), "focalPoint.y");
    // Half a hotspot is not a hotspot, and the missing HALF is what is named.
    expectValidationError(await put(H, url, { focalPoint: { x: 0.5 } }), "focalPoint.y");
    expectValidationError(await put(H, url, { focalPoint: { x: 0.5, y: 0.5 }, nope: 1 }), "nope");
    const kept = await prisma.asset.findFirstOrThrow({ where: { id: image.id } });
    expect(Number(kept.focalX)).toBeCloseTo(0.4, 6);

    const svg = (await upload(H, multipart("i.svg", "image/svg+xml", SVG_BYTES))).json().asset;
    const refused = await put(H, `/admin/media/${svg.id}/focal-point`, {
      focalPoint: { x: 0.5, y: 0.5 },
    });
    expect(refused.statusCode, refused.body.slice(0, 200)).toBeGreaterThanOrEqual(400);
    expect(refused.statusCode).toBeLessThan(500);
    await expectPersisted("asset", { id: svg.id }, { focalX: null });

    expectError(
      await put(H, `/admin/media/${MISSING}/focal-point`, { focalPoint: { x: 0.5, y: 0.5 } }),
      404,
    );
  });

  it("S7/S8/S9 leaks nothing and is closed to everyone else", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const image = await anImage(H);
    const url = `/admin/media/${image.id}/focal-point`;
    const body = { focalPoint: { x: 0.2, y: 0.3 } };

    expectError(await put({}, url, body), 401);
    expectError(await put(GARBAGE, url, body), 401);
    expectError(await put(await otherAdmin(), url, body), 403);
    await expectPersisted("asset", { id: image.id }, { focalX: null });

    const res = await put(H, url, body);
    expectNoPii(res.json());
    expectNoStorageLeak(res.json(), "the focal-point response");
  });
});

// --- another organisation's asset (#1111) -----------------------------------
//
// The library LIST was narrowed to the acting organisation; the four by-id
// handlers read `getMedia` — by id alone — and an operator in A read B's asset
// and moved its focal point. Each scenario asserts the 404, that B's row did not
// move (a 404 thrown after the write would pass the status half), and A's own
// asset as the control: a route that refuses everybody passes both.

async function assetsInTwoOrganizations() {
  const tag = unique();
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  const operator = await asOperatorIn(app, a, ["media:manage"]);
  // Different sizes, so different bytes: uploads are content-addressed, and two
  // identical PNGs would be ONE asset — moving "theirs" would move "ours".
  const ours = await anImage(operator.headers, 80, 60);
  const theirs = await anImage(operator.headers, 81, 61);
  await prisma.asset.update({ where: { id: theirs.id }, data: { organizationId: b.id } });
  // The fixture's premise, stated: an upload acting in A lands in A.
  expect((await prisma.asset.findUniqueOrThrow({ where: { id: ours.id } })).organizationId).toBe(
    a.id,
  );
  return { H: operator.headers, ours, theirs };
}

const assetRow = (id: string) => prisma.asset.findUnique({ where: { id } });

describe("GET /admin/media/{id} — another organisation's asset (#1111)", () => {
  it("🔴 404s B's asset exactly as it 404s an unknown one", async () => {
    const { H, ours, theirs } = await assetsInTwoOrganizations();
    expectError(await get(H, `/admin/media/${theirs.id}`), 404);
    expect((await get(H, `/admin/media/${ours.id}`)).statusCode).toBe(200);
  });
});

describe("GET /admin/media/{id}/usages — another organisation's asset (#1111)", () => {
  it("🔴 404s B's asset rather than listing what uses it", async () => {
    const { H, ours, theirs } = await assetsInTwoOrganizations();
    expectError(await get(H, `/admin/media/${theirs.id}/usages`), 404);
    expect((await get(H, `/admin/media/${ours.id}/usages`)).statusCode).toBe(200);
  });
});

describe("PUT /admin/media/{id}/focal-point — another organisation's asset (#1111)", () => {
  it("🔴 404s B's asset and leaves its row exactly as it was", async () => {
    const { H, ours, theirs } = await assetsInTwoOrganizations();
    const before = await assetRow(theirs.id);
    const point = { focalPoint: { x: 0.1, y: 0.1 } };

    expectError(await put(H, `/admin/media/${theirs.id}/focal-point`, point), 404);
    expect(await assetRow(theirs.id)).toEqual(before);

    expect((await put(H, `/admin/media/${ours.id}/focal-point`, point)).statusCode).toBe(200);
  });
});

describe("DELETE /admin/media/{id} — another organisation's asset (#1111)", () => {
  it("🔴 404s B's asset and deletes nothing", async () => {
    const { H, ours, theirs } = await assetsInTwoOrganizations();
    const objectsBefore = objects.size;

    expectError(await del(H, `/admin/media/${theirs.id}`), 404);
    expect(await assetRow(theirs.id), "B's asset row was deleted").not.toBeNull();
    expect(objects.size, "B's stored objects were deleted").toBe(objectsBefore);

    expect((await del(H, `/admin/media/${ours.id}`)).statusCode).toBe(204);
    expect(await assetRow(ours.id)).toBeNull();
  });
});

describe("POST /admin/bulk/media — delete (D12 of #1470)", () => {
  const bulk = (H: Headers, ids: string[]) =>
    app.inject({
      method: "POST",
      url: "/admin/bulk/media",
      headers: H,
      payload: { action: "delete", ids },
    });

  it("deletes what nothing shows, refuses what an entry shows, and the one does not stop the other", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const used = await anImage(H);
    await entryHolding(H, used.id);
    const unused = await anImage(H, 90, 70);

    const { originalName } = await prisma.asset.findUniqueOrThrow({ where: { id: unused.id } });
    const res = await bulk(H, [used.id, unused.id]);

    expect(res.statusCode, res.body).toBe(200);
    const audited = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: unused.id, action: "media.deleted" },
    });
    expect(audited.metadata, "the operator's batch delete no longer names the file").toMatchObject({
      cause: "operator",
      originalName,
    });
    expect(res.json()).toMatchObject({ processed: 2, succeeded: 1, failed: 1 });
    expect(await assetRow(unused.id)).toBeNull();
    expect(await assetRow(used.id), "an asset in use was deleted").not.toBeNull();
    const refused = (res.json().results as { id: string; ok: boolean; errorKey?: string }[]).find(
      (row) => row.id === used.id,
    )!;
    expect(refused.ok).toBe(false);
    expect(refused.errorKey).toBeTruthy();
  });

  it("🔴 does not reach another organisation's asset", async () => {
    const { H, ours, theirs } = await assetsInTwoOrganizations();

    const res = await bulk(H, [theirs.id, ours.id]);

    expect(res.json()).toMatchObject({ succeeded: 1, failed: 1 });
    expect(await assetRow(theirs.id), "B's asset row was deleted").not.toBeNull();
    expect(await assetRow(ours.id)).toBeNull();
  });

  it("403 for an admin who cannot reach the library, and nothing is deleted", async () => {
    const { cookie } = await asAdmin(app);
    const image = await anImage({ cookie });
    expectError(await bulk(await otherAdmin(), [image.id]), 403);
    expect(await assetRow(image.id)).not.toBeNull();
  });
});
