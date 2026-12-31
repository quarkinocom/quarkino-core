import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import sharp from "sharp";
import type { FastifyInstance } from "fastify";

/**
 * `PUT /admin/media/{id}/poster` — a video carries a poster the client supplies
 * (#1129).
 *
 * A poster is an IMAGE asset linked to a VIDEO asset. Nothing is extracted on
 * the server (#701): the client captures a frame in the browser or uploads an
 * image, and the link is all that is stored. What this file holds:
 *
 * - the link, and that neither asset's bytes are touched;
 * - 🔒 the poster has the video's privacy. A poster shows what the video shows,
 *   so a public poster on a private video discloses it. The database holds the
 *   rule in both directions, and the file asserts it by changing an asset's
 *   privacy underneath a link, since no surface can;
 * - 🔒 another organisation's video or image is the 404 an unknown id is;
 * - deleting the poster: refused while used, forced with `SET NULL`, the video
 *   still readable, and the public page no longer showing the dead image;
 * - the public page of an entry showing the video carries the poster;
 * - a poster uploaded direct-to-bucket (M60) links exactly as one uploaded
 *   in-process.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

// The shared in-memory Redis, so the composed page really caches: a poster
// change that did not reach the cache would be served stale from it.
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const objects = vi.hoisted(() => new Map<string, Buffer>());
// Both accessors are the one fake: `storageForTarget(null)` calls the module's
// own `getMediaStorage` binding, which a module mock does not intercept.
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
      return { body: Readable.from(bytes), contentLength: bytes.length, contentType: "image/png" };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `https://bucket.test/${key}`,
    headObject: async (key: string) =>
      objects.has(key) ? { contentLength: objects.get(key)!.length } : null,
    createUploadGrant: (input: { key: string; expiresInSeconds: number }) =>
      Promise.resolve({
        url: "https://storage.test/bucket",
        fields: { key: input.key, Policy: "cG9saWN5", "X-Amz-Signature": "sig" },
        key: input.key,
        expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
      }),
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { resolveMessage } = await import("../../../src/i18n/message-catalog.js");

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

type Headers = Record<string, string | undefined>;
type Asset = { id: string; kind: string; poster: unknown } & Record<string, unknown>;

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const setPoster = (headers: Headers, videoId: string, posterAssetId: unknown) =>
  app.inject({
    method: "PUT",
    url: `/admin/media/${videoId}/poster`,
    headers,
    payload: { posterAssetId },
  });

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

async function upload(H: Headers, filename: string, contentType: string, bytes: Buffer) {
  const file = multipart(filename, contentType, bytes);
  const res = await app.inject({
    method: "POST",
    url: "/admin/media",
    headers: { ...H, ...file.headers },
    payload: file.payload,
  });
  expect(res.statusCode, `upload failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().asset as Asset;
}

/** A real PNG: the pipeline sniffs the bytes. Sizes vary, so no two dedupe. */
let shade = 0;
async function anImage(H: Headers): Promise<Asset> {
  shade += 1;
  const bytes = await sharp({
    create: { width: 40 + shade, height: 30, channels: 3, background: { r: shade, g: 90, b: 40 } },
  })
    .png()
    .toBuffer();
  return upload(H, `poster-${unique()}.png`, "image/png", bytes);
}

/** A minimal genuine MP4 header; the tail makes each one distinct bytes. */
function mp4(): Buffer {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from("ftypisom"),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from("isomiso2mp41"),
    Buffer.from(unique()),
  ]);
}

const aVideo = (H: Headers) => upload(H, `clip-${unique()}.mp4`, "video/mp4", mp4());

const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
);

const row = (id: string) => prisma.asset.findUniqueOrThrow({ where: { id } });

/**
 * A refusal as status and message. The envelope carries the rendered message,
 * not its key, so the key is rendered from the catalogue to compare.
 */
const refusal = (res: { statusCode: number; json: () => { error: { message: string } } }) => [
  res.statusCode,
  res.json().error.message,
];
const refused = (status: number, key: string) => [status, resolveMessage(key, "en")];

/** A private asset: no surface makes one in the media library, so the fixture does. */
async function makePrivate(id: string) {
  await prisma.asset.update({ where: { id }, data: { isPrivate: true } });
}

async function admin(): Promise<Headers> {
  const { cookie } = await asAdmin(app);
  return { cookie };
}

describe("PUT /admin/media/{id}/poster — the link", () => {
  it("S1 🔴 links an image as a video's poster, and reading the video returns it", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const image = await anImage(H);
    const before = {
      video: await row(video.id),
      image: await row(image.id),
      objects: objects.size,
    };

    const res = await setPoster(H, video.id, image.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const poster = res.json().asset.poster;
    expect(poster).toMatchObject({ id: image.id });
    expect(poster.url).toContain(`/media/${image.id}/webp`);
    expect(Object.keys(poster.variants).sort()).toEqual([
      "card",
      "full",
      "large",
      "medium",
      "small",
      "thumb",
      "webp",
    ]);
    expect((await get(H, `/admin/media/${video.id}`)).json().asset.poster).toEqual(poster);
    // The list carries it too, from one batched read.
    const listed = (await get(H, "/admin/media")).json().assets as Asset[];
    expect(listed.find((asset) => asset.id === video.id)?.poster).toEqual(poster);
    expect(listed.find((asset) => asset.id === image.id)?.poster).toBeNull();

    // A link, and nothing else: neither asset's bytes, key or renditions moved.
    const after = { video: await row(video.id), image: await row(image.id) };
    expect(after.video).toEqual({ ...before.video, posterAssetId: image.id });
    expect(after.image).toEqual(before.image);
    expect(objects.size).toBe(before.objects);
  });

  it("S2 clears the poster with null, and a video that never had one reads null", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const image = await anImage(H);
    expect((await get(H, `/admin/media/${video.id}`)).json().asset.poster).toBeNull();
    expect((await setPoster(H, video.id, image.id)).statusCode).toBe(200);

    const cleared = await setPoster(H, video.id, null);

    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().asset.poster).toBeNull();
    expect((await row(video.id)).posterAssetId).toBeNull();
    // The image is untouched and still an asset of its own.
    expect((await get(H, `/admin/media/${image.id}`)).statusCode).toBe(200);
  });

  it("S3 refuses what is not a video, and a poster that is not an image, each by its own key", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const other = await aVideo(H);
    const image = await anImage(H);
    const svg = await upload(H, "icon.svg", "image/svg+xml", SVG_BYTES);

    const cases: [string, string, string][] = [
      [image.id, (await anImage(H)).id, "media.poster_not_video"],
      [video.id, other.id, "media.poster_not_image"],
      [video.id, svg.id, "media.poster_not_image"],
      // Its own poster: a video is not an image, so no chain can start.
      [video.id, video.id, "media.poster_not_image"],
    ];
    const refusals = [];
    for (const [target, poster] of cases) refusals.push(await setPoster(H, target, poster));

    expect(refusals.map(refusal)).toEqual(cases.map(([, , key]) => refused(400, key)));
    expect((await row(video.id)).posterAssetId).toBeNull();
    expect((await row(image.id)).posterAssetId).toBeNull();
  });

  it("S4 validates the body: the field is required, a string or null, and alone", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const url = `/admin/media/${video.id}/poster`;

    expectValidationError(
      await app.inject({ method: "PUT", url, headers: H, payload: {} }),
      "posterAssetId",
    );
    expectValidationError(await setPoster(H, video.id, 42), "posterAssetId");
    expectValidationError(await setPoster(H, video.id, ""), "posterAssetId");
    expectValidationError(await setPoster(H, video.id, "c".repeat(41)), "posterAssetId");
    expectValidationError(
      await app.inject({
        method: "PUT",
        url,
        headers: H,
        payload: { posterAssetId: null, nope: 1 },
      }),
      "nope",
    );
  });

  it("S5 404s a video id that names nothing, and a poster id that names nothing", async () => {
    const H = await admin();
    const video = await aVideo(H);

    expectError(await setPoster(H, MISSING, null), 404);
    const unknown = await setPoster(H, video.id, MISSING);
    expectError(unknown, 404);
    expect(refusal(unknown)).toEqual(refused(404, "media.poster_not_found"));
  });

  it("S6 carries no storage key, bucket URL or checksum, and is closed to everyone else", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const image = await anImage(H);
    const res = await setPoster(H, video.id, image.id);
    expectNoPii(res.json());
    const serialised = res.body;
    for (const needle of [
      "storageKey",
      "bucket.test",
      "checksum",
      (await row(image.id)).storageKey,
    ]) {
      expect(serialised).not.toContain(needle);
    }

    await setPoster(H, video.id, null);
    expectError(await setPoster({}, video.id, image.id), 401);
    expectError(await setPoster({ cookie: "access_token=nope" }, video.id, image.id), 401);
    const contentOnly = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await setPoster({ cookie: contentOnly.cookie }, video.id, image.id), 403);
    expect((await row(video.id)).posterAssetId).toBeNull();
  });
});

describe("PUT /admin/media/{id}/poster — 🔒 the poster has the video's privacy", () => {
  it("S7 🔴 refuses a public poster on a private video, and a private poster on a public one", async () => {
    const H = await admin();
    const privateVideo = await aVideo(H);
    const publicVideo = await aVideo(H);
    const publicImage = await anImage(H);
    const privateImage = await anImage(H);
    await makePrivate(privateVideo.id);
    await makePrivate(privateImage.id);

    const disclosing = await setPoster(H, privateVideo.id, publicImage.id);
    const broken = await setPoster(H, publicVideo.id, privateImage.id);

    expect(refusal(disclosing)).toEqual(refused(400, "media.poster_visibility"));
    expect(refusal(broken)).toEqual(refused(400, "media.poster_visibility"));
    expect((await row(privateVideo.id)).posterAssetId).toBeNull();
    expect((await row(publicVideo.id)).posterAssetId).toBeNull();

    // The control: matching privacy links, both ways.
    expect((await setPoster(H, privateVideo.id, privateImage.id)).statusCode).toBe(200);
    expect((await setPoster(H, publicVideo.id, publicImage.id)).statusCode).toBe(200);
  });

  it("S8 🔴 the database refuses a later change to either asset's privacy under a link", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const image = await anImage(H);
    expect((await setPoster(H, video.id, image.id)).statusCode).toBe(200);

    // No surface changes an asset's privacy, so these are the writers a later
    // one would be. Either side of the link, and a link written past the
    // service — each refused by `assets_poster_matches_video`.
    await expect(makePrivate(video.id)).rejects.toThrow(/poster/);
    await expect(makePrivate(image.id)).rejects.toThrow(/poster/);
    const loose = await anImage(H);
    await makePrivate(loose.id);
    await expect(
      prisma.asset.update({ where: { id: video.id }, data: { posterAssetId: loose.id } }),
    ).rejects.toThrow(/poster/);

    expect(await row(video.id)).toMatchObject({ isPrivate: false, posterAssetId: image.id });
    expect((await row(image.id)).isPrivate).toBe(false);
    // Unlinked, the image's privacy is its own again.
    await setPoster(H, video.id, null);
    await expect(makePrivate(image.id)).resolves.toBeUndefined();
  });
});

describe("PUT /admin/media/{id}/poster — 🔒 another organisation's asset", () => {
  async function twoOrganizations() {
    const tag = unique();
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const ours = await asOperatorIn(app, a, ["media:manage"]);
    const theirs = await asOperatorIn(app, b, ["media:manage"]);
    return { a, b, ours: ours.headers, theirs: theirs.headers };
  }

  it("S9 🔴 404s their image as a poster exactly as an id that names nothing", async () => {
    const { ours, theirs } = await twoOrganizations();
    const video = await aVideo(ours);
    const theirImage = await anImage(theirs);

    const foreign = await setPoster(ours, video.id, theirImage.id);
    const unknown = await setPoster(ours, video.id, MISSING);

    expectError(foreign, 404);
    // Byte for byte, so the answer never confirms the id exists.
    expect(foreign.body).toBe(unknown.body);
    expect((await row(video.id)).posterAssetId).toBeNull();
    // The control: our own image links.
    expect((await setPoster(ours, video.id, (await anImage(ours)).id)).statusCode).toBe(200);
  });

  it("S10 🔴 404s their video, and leaves its row as it was", async () => {
    const { ours, theirs } = await twoOrganizations();
    const theirVideo = await aVideo(theirs);
    const ourImage = await anImage(ours);
    const before = await row(theirVideo.id);

    expectError(await setPoster(ours, theirVideo.id, ourImage.id), 404);
    expectError(await setPoster(ours, theirVideo.id, null), 404);
    expect(await row(theirVideo.id)).toEqual(before);
  });
});

/**
 * A routable type with one VIDEO field and a published entry showing `videoId`.
 * The public page is where a poster reaches a reader.
 */
async function entryShowing(H: Headers, videoId: string) {
  const type = (
    await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: `vid${unique()}`, name: "Film", kind: "COLLECTION", isRoutable: true },
    })
  ).json().contentType;
  const field = (
    await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: H,
      payload: { key: `clip${unique()}`, label: "Clip", type: "VIDEO" },
    })
  ).json().field;
  const attached = await app.inject({
    method: "POST",
    url: `/admin/content-types/${type.id}/fields`,
    headers: H,
    payload: { fieldId: field.id },
  });
  expect(attached.statusCode, attached.body.slice(0, 200)).toBe(200);
  const slug = `e-${unique()}`;
  const created = await app.inject({
    method: "POST",
    url: "/admin/entries",
    headers: H,
    payload: {
      contentTypeId: type.id,
      title: "Film",
      slug,
      data: { [field.key as string]: videoId },
    },
  });
  expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
  const published = await app.inject({
    method: "POST",
    url: `/admin/entries/${created.json().entry.id}/publish`,
    headers: H,
    payload: {},
  });
  expect(published.statusCode, published.body.slice(0, 200)).toBe(200);
  // The composed page, which is the one the cache holds.
  const composed = () => app.inject({ method: "GET", url: `/content/${type.key}/${slug}/page` });
  const cacheKey = `page:v1:${type.key}:en:public:${slug}`;
  /** The video field as the cached page shows it, and whether a body is cached. */
  const page = async () => {
    const res = await composed();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    return {
      video: res.json().entry.fields[field.key as string],
      cached: fakeRedis.store.has(cacheKey),
    };
  };
  return { page, cacheKey };
}

describe("the poster on the public page", () => {
  it("S11 carries the poster in the video's DTO, and follows a change without a stale page", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const image = await anImage(H);
    const { page, cacheKey } = await entryShowing(H, video.id);
    const first = await page();
    expect(first.video.poster).toBeNull();
    expect(first.cached, "the page must be cached for this to test the cache").toBe(true);

    expect((await setPoster(H, video.id, image.id)).statusCode).toBe(200);
    // The link reached the cache: the cached body is gone, not served stale.
    expect(fakeRedis.store.has(cacheKey)).toBe(false);
    const shown = (await page()).video;
    expect(shown).toMatchObject({ id: video.id, kind: "VIDEO", poster: { id: image.id } });
    expect(shown.poster.url).toContain(`/media/${image.id}/webp`);
    // The proxy serves it: a public poster of a public video.
    expect((await app.inject({ method: "GET", url: `/media/${image.id}/webp` })).statusCode).toBe(
      200,
    );

    expect((await setPoster(H, video.id, null)).statusCode).toBe(200);
    expect((await page()).video.poster).toBeNull();
  });
});

describe("deleting the poster", () => {
  it("S12 🔴 is refused while a video uses it, and forced it leaves the video readable without one", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const image = await anImage(H);
    const { page, cacheKey } = await entryShowing(H, video.id);
    expect((await setPoster(H, video.id, image.id)).statusCode).toBe(200);
    const cachedWithPoster = await page();
    expect(cachedWithPoster.video.poster).toMatchObject({ id: image.id });
    expect(cachedWithPoster.cached).toBe(true);

    // A usage like any other: named, and counted by the delete.
    const usages = (await get(H, `/admin/media/${image.id}/usages`)).json();
    expect(usages).toEqual({
      usages: [{ ownerType: "asset", ownerId: video.id, group: "poster", sortOrder: 0 }],
      total: 1,
    });
    expectError(
      await app.inject({ method: "DELETE", url: `/admin/media/${image.id}`, headers: H }),
      409,
    );
    expect((await row(video.id)).posterAssetId).toBe(image.id);

    const forced = await app.inject({
      method: "DELETE",
      url: `/admin/media/${image.id}?force=true`,
      headers: H,
    });

    expect(forced.statusCode, forced.body.slice(0, 200)).toBe(204);
    expect((await row(video.id)).posterAssetId).toBeNull();
    const read = await get(H, `/admin/media/${video.id}`);
    expect(read.statusCode).toBe(200);
    expect(read.json().asset.poster).toBeNull();
    // The cached page recorded the poster as something it shows, so the delete
    // reached it: the body is gone rather than pointing at an image that is.
    expect(fakeRedis.store.has(cacheKey)).toBe(false);
    expect((await page()).video.poster).toBeNull();
  });

  it("S13 keeps a poster in use out of the orphan report", async () => {
    const H = await admin();
    const video = await aVideo(H);
    const poster = await anImage(H);
    const unused = await anImage(H);
    expect((await setPoster(H, video.id, poster.id)).statusCode).toBe(200);
    // Past the grace period, so only a reference keeps an asset off the report.
    await prisma.asset.updateMany({ data: { createdAt: new Date("2020-01-01T00:00:00Z") } });

    const report = (await get(H, "/admin/media/orphans?pageSize=100")).json();
    const ids = (report.assets as { id: string }[]).map((asset) => asset.id);

    expect(ids).toContain(unused.id);
    expect(ids).not.toContain(poster.id);
  });
});

describe("a poster uploaded direct-to-bucket (M60)", () => {
  async function directImage(H: Headers): Promise<Asset> {
    const bytes = await sharp({
      create: { width: 33, height: 21, channels: 3, background: { r: 200, g: 10, b: 10 } },
    })
      .png()
      .toBuffer();
    const minted = await app.inject({
      method: "POST",
      url: "/admin/media/uploads",
      headers: H,
      payload: {
        policyKey: "default",
        originalName: "frame.png",
        contentType: "image/png",
        sizeBytes: bytes.length,
      },
    });
    expect(minted.statusCode, minted.body.slice(0, 200)).toBe(201);
    const grantId = minted.json().grant.id as string;
    const grant = await prisma.uploadGrant.findUniqueOrThrow({ where: { id: grantId } });
    objects.set(grant.storageKey, bytes);
    const confirmed = await app.inject({
      method: "POST",
      url: `/admin/media/uploads/${grantId}/confirm`,
      headers: H,
    });
    expect(confirmed.statusCode, confirmed.body.slice(0, 200)).toBe(200);
    return confirmed.json().asset as Asset;
  }

  it("S14 links exactly as one uploaded in-process", async () => {
    const H = await admin();
    const direct = await directImage(H);
    const inProcess = await anImage(H);
    // The confirm's answer is the same asset shape, poster field included.
    expect(direct.poster).toBeNull();
    expect(Object.keys(direct).sort()).toEqual(Object.keys(inProcess).sort());

    const first = await aVideo(H);
    const second = await aVideo(H);
    const viaDirect = (await setPoster(H, first.id, direct.id)).json().asset.poster;
    const viaProcess = (await setPoster(H, second.id, inProcess.id)).json().asset.poster;

    expect(viaDirect.id).toBe(direct.id);
    expect(Object.keys(viaDirect.variants).sort()).toEqual(Object.keys(viaProcess.variants).sort());
    // The two files have names and bytes of their own, which the rest of an address says.
    for (const poster of [viaDirect, viaProcess]) {
      expect(poster.url).toContain(`/media/${poster.id}/webp/`);
    }
  });
});
