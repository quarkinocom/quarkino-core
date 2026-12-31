import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The public media proxy (T30.13) — two routes, one handler, and the only reason
 * the bucket can stay private.
 *
 * ## What the proxy is actually for
 *
 * Not convenience. Object storage hands out URLs that leak the bucket name and
 * the key layout, cannot be revoked, and carry whatever cache headers the bucket
 * was configured with years ago. Serving the bytes through our own domain means
 * WE own the headers, the verdict check and the 404 — and it means an asset can
 * stop being public without anybody rotating a URL.
 *
 * So the interesting assertions here are not "the bytes came back". They are:
 * which headers, which refusals, and whether a refusal can be told apart from a
 * miss.
 *
 * ## Coverage referenced rather than repeated
 *
 * `test/integration/media-admin.test.ts` drives the upload pipeline end to end
 * and asserts the happy `webp` variant and the original's content type. This
 * file does not re-test the pipeline; it tests the proxy's contract, and the
 * half of AC 1 nothing covers — that an unknown variant name is a 404 rather
 * than a quiet fall back to the original.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// In-memory S3, so the proxy streams real bytes without a bucket.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string | undefined,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = store.get(key);
        if (!object) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return {
          Body: Readable.from(object.body),
          ContentType: object.contentType,
          ContentLength: object.body.length,
        };
      }
      if (command.__type === "delete") {
        store.delete(key);
        return {};
      }
      return {};
    }
  }
  const cmd = (type: string) =>
    class {
      __type = type;
      constructor(public input: Record<string, unknown>) {}
    };
  return {
    S3Client,
    PutObjectCommand: cmd("put"),
    GetObjectCommand: cmd("get"),
    DeleteObjectCommand: cmd("delete"),
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

const IMMUTABLE = "public, max-age=31536000, immutable";

let app: FastifyInstance;
let addresses = 0;
let currentIp = "10.31.0.1";

/** Its own client address per test — the public tier is 100/minute keyed by IP. */
const ip = () => `10.31.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;

const get = (url: string) => app.inject({ method: "GET", url, remoteAddress: currentIp });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  currentIp = ip();
});

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----qa" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const png = (width = 800, height = 600) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<rect width="${width}" height="${height}" fill="#c8102e"/></svg>`,
    ),
  )
    .png()
    .toBuffer();

interface UploadedAsset {
  id: string;
  kind: string;
  mimeType: string;
  variants: Record<string, { url: string; width: number; height: number }>;
}

/** Upload through the real admin route, so the variants are the pipeline's own. */
async function upload(filename: string, contentType: string, bytes: Buffer) {
  const admin = await asAdmin(app);
  const file = multipart(filename, contentType, bytes);
  const res = await app.inject({
    method: "POST",
    url: "/admin/media",
    headers: { cookie: admin.cookie, ...file.headers },
    payload: file.payload,
  });
  expect(res.statusCode, `upload failed: ${res.body.slice(0, 300)}`).toBe(201);
  return res.json().asset as UploadedAsset;
}

describe("GET /media/{assetId} — the proxy that lets the bucket stay private", () => {
  it("S1 happy — an image streams with the immutable cache and the sniffing guard", async () => {
    const bytes = await png();
    const asset = await upload("hero.png", "image/png", bytes);

    const res = await get(`/media/${asset.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.headers["cache-control"]).toBe(IMMUTABLE);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(
      res.rawPayload.equals(bytes),
      "the proxy streams the stored object, not a re-encoding of it",
    ).toBe(true);
  });

  it("🔴 S2 happy — a RAW document is forced to download under a locked-down policy", async () => {
    // A genuinely different input, and the one that matters: an image rendering
    // inline is the point of the endpoint, while an uploaded PDF or Word file
    // rendering inline is a document executing in OUR origin. The two branches
    // are one `if` apart in the handler.
    const asset = await upload("terms.pdf", "application/pdf", Buffer.from("%PDF-1.4 terms"));

    const res = await get(`/media/${asset.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="terms.pdf"');
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.headers["cache-control"]).toBe(IMMUTABLE);
  });

  it("🔴 S3 notfound — a missing, a PRIVATE and an unservable asset are one indistinguishable 404", async () => {
    // Three different reasons, one answer, and that is the assertion. "This file
    // is private" tells a caller the id was right; "this file is infected" tells
    // them it is here. The bodies are compared to each other rather than to a
    // literal, so a future message change cannot split them apart quietly.
    const priv = await upload("case.pdf", "application/pdf", Buffer.from("%PDF-1.4 case"));
    const bad = await upload("art.png", "image/png", await png(100, 100));
    await prisma.asset.update({ where: { id: priv.id }, data: { isPrivate: true } });
    await prisma.asset.update({ where: { id: bad.id }, data: { scanStatus: "INFECTED" } });

    const missing = await get("/media/no-such-asset-id");
    const privateOne = await get(`/media/${priv.id}`);
    const infected = await get(`/media/${bad.id}`);

    for (const res of [missing, privateOne, infected]) expectError(res, 404, "NOT_FOUND");
    expect(privateOne.json()).toEqual(missing.json());
    expect(infected.json()).toEqual(missing.json());
    for (const res of [privateOne, infected]) {
      expect(res.headers["content-disposition"]).toBeUndefined();
      expect(res.headers["cache-control"]).not.toBe(IMMUTABLE);
    }
  });

  it("S4 — an SVG is served under a policy that cannot execute script", async () => {
    // SVGs are sanitized on upload; this is the second line, for a direct
    // navigation to the asset URL.
    const asset = await upload(
      "logo.svg",
      "image/svg+xml",
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>'),
    );
    const res = await get(`/media/${asset.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg");
    expect(res.headers["content-security-policy"]).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("S5 — the proxy sets no cookie and needs no credential", async () => {
    const asset = await upload("open.png", "image/png", await png(64, 64));
    const res = await get(`/media/${asset.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});

describe("GET /media/{assetId}/{variant} — a named rendition, or nothing", () => {
  it("S1 happy — two different renditions, each WebP under a revalidating cache (F-410)", async () => {
    const asset = await upload("hero.png", "image/png", await png(1200, 900));
    expect(
      Object.keys(asset.variants).sort(),
      "the fixture must actually have renditions, or every assertion below is vacuous",
    ).toEqual(["card", "full", "large", "medium", "small", "thumb", "webp"]);

    const thumb = await get(`/media/${asset.id}/thumb`);
    const full = await get(`/media/${asset.id}/full`);
    for (const res of [thumb, full]) {
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("image/webp");
      expect(res.headers["cache-control"]).toBe("public, max-age=0, must-revalidate");
      expect(res.headers.etag).toBeTruthy();
      expect(res.rawPayload.length).toBeGreaterThan(0);
    }
    expect(
      thumb.rawPayload.equals(full.rawPayload),
      "two renditions of one image must not be the same bytes",
    ).toBe(false);
  });

  it("🔴 S2 AC1 — an unknown variant name is a 404, never a quiet fall back to the original", async () => {
    // AC 1's first half, and the assertion is about what did NOT come back. A
    // handler that fell back would answer 200 with the original's bytes and look
    // entirely reasonable — so the test compares against those bytes rather than
    // against a status code alone.
    const bytes = await png(300, 200);
    const asset = await upload("hero.png", "image/png", bytes);

    const original = await get(`/media/${asset.id}`);
    expect(original.statusCode).toBe(200);

    for (const name of ["ghost", "webp2", "ORIGINAL", "thumbnail"]) {
      const res = await get(`/media/${asset.id}/${name}`);
      expectError(res, 404, "NOT_FOUND");
      expect(res.rawPayload.equals(original.rawPayload)).toBe(false);
      expect(res.headers["cache-control"]).not.toBe(IMMUTABLE);
    }
  });

  it("🔴 S3 AC1 — `original` names the raw file, and the un-variant route agrees with it", async () => {
    // AC 1's third clause. Two URLs for one thing is two chances to disagree
    // about the content type, and a proxy that answered `image/webp` for the
    // original would corrupt every download of a PDF.
    const bytes = await png(320, 240);
    const asset = await upload("hero.png", "image/png", bytes);

    const bare = await get(`/media/${asset.id}`);
    const named = await get(`/media/${asset.id}/original`);
    expect(named.statusCode).toBe(200);

    // 🔴 Both an ABSOLUTE and an agreement assertion, because agreement alone
    // cannot fail when the two routes are wrong TOGETHER — which is exactly
    // what a single shared code path makes likely. Sabotaging the resolved
    // content type to a constant left an agreement-only version of this
    // scenario green.
    expect(named.headers["content-type"]).toContain("image/png");
    expect(named.headers["content-type"]).toBe(bare.headers["content-type"]);
    expect(named.headers["cache-control"]).toBe(bare.headers["cache-control"]);
    expect(named.rawPayload.equals(bare.rawPayload)).toBe(true);
    expect(named.rawPayload.equals(bytes)).toBe(true);

    // …and a type the pipeline never produces, so the assertion is about the
    // ASSET's own type rather than about "whatever images are served as".
    const pdf = await upload("terms.pdf", "application/pdf", Buffer.from("%PDF-1.4 terms"));
    const pdfNamed = await get(`/media/${pdf.id}/original`);
    expect(pdfNamed.headers["content-type"]).toContain("application/pdf");
    expect(pdfNamed.headers["content-type"]).toBe(
      (await get(`/media/${pdf.id}`)).headers["content-type"],
    );
  });

  it("🔴 S4 — a variant name is a key into a map, never a path", async () => {
    // The variant reaches a storage key. If it were concatenated rather than
    // looked up, these would address objects outside the asset's own prefix.
    const asset = await upload("hero.png", "image/png", await png(200, 150));
    for (const name of ["..", "../original", encodeURIComponent("../../etc/passwd"), "%2e%2e"]) {
      const res = await get(`/media/${asset.id}/${name}`);
      expect([404, 400].includes(res.statusCode), `${name} answered ${res.statusCode}`).toBe(true);
      expect(res.headers["cache-control"]).not.toBe(IMMUTABLE);
    }
  });

  it("S5 — a RAW document has no renditions, and asking for one is a 404", async () => {
    const asset = await upload("terms.pdf", "application/pdf", Buffer.from("%PDF-1.4 terms"));
    expect(asset.variants).toEqual({});
    expectError(await get(`/media/${asset.id}/thumb`), 404, "NOT_FOUND");
    // …while the same asset without a variant still streams.
    expect((await get(`/media/${asset.id}`)).statusCode).toBe(200);
  });

  it("S6 notfound — an unknown asset with a REAL variant name is still a 404", async () => {
    // The asset is resolved before the variant, so a valid rendition name buys
    // nothing against an id that does not exist.
    expectError(await get("/media/no-such-asset-id/webp"), 404, "NOT_FOUND");
  });

  it("🔴 S7 — a rendition of an unservable asset is refused with the asset, not with the file", async () => {
    // The verdict is on the ASSET, and the variants are separate objects in
    // storage. A check that ran per-object would have to be repeated for each
    // rendition, and the one somebody forgot would be the one that leaked.
    const asset = await upload("hero.png", "image/png", await png(150, 150));
    expect((await get(`/media/${asset.id}/webp`)).statusCode).toBe(200);

    await prisma.asset.update({ where: { id: asset.id }, data: { scanStatus: "INFECTED" } });
    for (const name of ["webp", "thumb", "small", "card", "medium", "large", "full", "original"]) {
      expectError(await get(`/media/${asset.id}/${name}`), 404, "NOT_FOUND");
    }
    expectError(await get(`/media/${asset.id}`), 404, "NOT_FOUND");
  });
});

describe("GET /media/{assetId}/{variant} — F-410: a cut that can change is not promised for a year", () => {
  it("🔴 F-410: the validator changes with the focal point, and a stale one gets the new cut", async () => {
    const asset = await upload("hero.png", "image/png", await png(800, 600));
    const first = await get(`/media/${asset.id}/card`);
    expect(first.headers["cache-control"]).not.toContain("immutable");
    const etag = String(first.headers.etag);
    const again = await app.inject({
      method: "GET",
      url: `/media/${asset.id}/card`,
      headers: { "if-none-match": etag },
      remoteAddress: currentIp,
    });
    expect(again.statusCode).toBe(304);

    const admin = await asAdmin(app);
    const moved = await app.inject({
      method: "PUT",
      url: `/admin/media/${asset.id}/focal-point`,
      headers: { cookie: admin.cookie },
      payload: { focalPoint: { x: 0.1, y: 0.9 } },
    });
    expect(moved.statusCode).toBe(200);
    const after = await app.inject({
      method: "GET",
      url: `/media/${asset.id}/card`,
      headers: { "if-none-match": etag },
      remoteAddress: currentIp,
    });
    expect(after.statusCode, "a visitor holding the old crop is given the new one").toBe(200);
    expect(after.headers.etag).not.toBe(etag);
  });

  it("🔴 the address an answer gives a size names its bytes: kept for a year, and new when the cut is", async () => {
    const asset = await upload("My Blue Vase.PNG", "image/png", await png(800, 600));
    const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, "");
    const card = pathOf(asset.variants.card!.url);
    expect(card).toMatch(new RegExp(`^/media/${asset.id}/card/my-blue-vase-[0-9a-f]{16}\\.webp$`));

    const versioned = await get(card);
    expect(versioned.statusCode).toBe(200);
    expect(versioned.headers["cache-control"]).toBe(IMMUTABLE);
    const plain = await get(`/media/${asset.id}/card`);
    expect(versioned.rawPayload.equals(plain.rawPayload)).toBe(true);
    // The name is for people: another one, or none, is the same file.
    const file = card.slice(card.lastIndexOf("-") + 1);
    for (const name of [`anything-${file}`, file]) {
      const res = await get(`/media/${asset.id}/card/${name}`);
      expect([res.statusCode, res.headers["cache-control"]]).toEqual([200, IMMUTABLE]);
    }
    const kept = await app.inject({
      method: "GET",
      url: card,
      headers: { "if-none-match": String(versioned.headers.etag) },
      remoteAddress: currentIp,
    });
    expect([kept.statusCode, kept.headers["cache-control"]]).toEqual([304, IMMUTABLE]);

    const admin = await asAdmin(app);
    const moved = await app.inject({
      method: "PUT",
      url: `/admin/media/${asset.id}/focal-point`,
      headers: { cookie: admin.cookie },
      payload: { focalPoint: { x: 0.1, y: 0.9 } },
    });
    const next = pathOf(moved.json().asset.variants.card.url);
    expect(next).not.toBe(card);
    expect((await get(next)).headers["cache-control"]).toBe(IMMUTABLE);
    // A page that still holds the old address gets today's cut, and is not told to keep it.
    const stale = await get(card);
    expect(stale.statusCode).toBe(200);
    expect(stale.headers["cache-control"]).toBe("public, max-age=0, must-revalidate");
  });

  it("a shared cache keeps one copy: no language, no shop and no cookie in the answer", async () => {
    const asset = await upload("hero.png", "image/png", await png(300, 200));
    for (const url of [`/media/${asset.id}`, `/media/${asset.id}/thumb`]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { "accept-language": "fa", "x-storefront-key": "nobody" },
        remoteAddress: currentIp,
      });
      expect(res.statusCode).toBe(200);
      expect(String(res.headers.vary ?? "")).not.toMatch(/accept-language|storefront|cookie/i);
      expect(res.headers["content-language"]).toBeUndefined();
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
    // The refusal is a sentence, and still says whose language it is in.
    const refused = await get(`/media/${asset.id}/ghost/x.webp`);
    // 🔴 And a page of another origin can read it: with `same-origin` the browser reported
    // a blocked response, not a picture that is gone.
    for (const url of [`/media/${asset.id}/ghost`, "/media/nobody", "/media/nobody/card"]) {
      const gone = await get(url);
      expect([gone.statusCode, gone.headers["cross-origin-resource-policy"]], url).toEqual([
        404,
        "cross-origin",
      ]);
    }
    expect(refused.statusCode).toBe(404);
    expect(String(refused.headers.vary)).toMatch(/accept-language/i);
    expect(refused.headers["cache-control"]).not.toBe(IMMUTABLE);
  });

  it("the original keeps its immutable promise: its address is its content", async () => {
    const asset = await upload("hero.png", "image/png", await png(300, 200));
    expect((await get(`/media/${asset.id}`)).headers["cache-control"]).toBe(IMMUTABLE);
  });
});

describe("GET /media/{assetId} — F-411: a name outside Latin-1 is a header Node accepts", () => {
  it("🔴 F-411: a Persian-named PDF downloads, with an RFC 6266 filename*", async () => {
    const asset = await upload("terms.pdf", "application/pdf", Buffer.from("%PDF-1.4 terms"));
    await prisma.asset.update({
      where: { id: asset.id },
      data: { originalName: "\u06af\u0632\u0627\u0631\u0634.pdf" },
    });
    const res = await get(`/media/${asset.id}`);
    expect(res.statusCode).toBe(200);
    const disposition = String(res.headers["content-disposition"]);
    expect(disposition).toContain("filename*=UTF-8''%DA%AF%D8%B2%D8%A7%D8%B1%D8%B4.pdf");
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]*"; /);
  });
});
