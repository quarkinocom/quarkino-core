import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";

// In-memory S3 so nothing hits a real bucket. The command classes here are what
// the storage adapter instantiates (its import is redirected to this mock).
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
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T3.3 — admin media upload API + public /media proxy (e2e via app.inject).

async function pngBytes(width = 800, height = 600): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#c8102e"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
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

/**
 * A minimal but GENUINE MP4 header: a `ftyp` box with the `isom` brand.
 *
 * `Buffer.from("fake-mp4-bytes")` was enough until M36 T36.1c, when every
 * upload path started sniffing what it was actually handed. A file claiming to
 * be a video whose bytes are not one is now refused — which is the point — so
 * the fixture has to be a video rather than a promise of one.
 */
const MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from("ftypisom"),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from("isomiso2mp41"),
]);

describe("admin media API + /media proxy", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const upload = (file: ReturnType<typeof multipart>, cookie = adminCookie) =>
    app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie, ...file.headers },
      payload: file.payload,
    });

  it("guards uploads: 401 without a token, 403 for a customer", async () => {
    const file = multipart("a.png", "image/png", await pngBytes());
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/admin/media",
          headers: file.headers,
          payload: file.payload,
        })
      ).statusCode,
    ).toBe(401);

    const customer = await prisma.user.create({ data: { email: "c@example.com" } });
    const res = await upload(file, `access_token=${app.jwt.sign({ userId: customer.id })}`);
    expect(res.statusCode).toBe(403);
  });

  it("AC2 uploads an image → WebP variants + proxied urls, and streams them back", async () => {
    const res = await upload(multipart("hero.png", "image/png", await pngBytes(2000, 1500)));
    expect(res.statusCode).toBe(201);
    const asset = res.json().asset;

    expect(asset.kind).toBe("IMAGE");
    expect(Object.keys(asset.variants).sort()).toEqual([
      "card",
      "full",
      "large",
      "medium",
      "small",
      "thumb",
      "webp",
    ]);
    // proxied, never a raw bucket url
    expect(asset.url).toContain(`http://localhost:4000/media/${asset.id}/webp/`);
    expect(asset.variants.card.url).toContain(`http://localhost:4000/media/${asset.id}/card/`);
    expect(asset.url).not.toContain("s3.test");

    // proxy streams the webp variant, revalidated rather than promised for a year (F-410)
    const webp = await app.inject({ method: "GET", url: `/media/${asset.id}/webp` });
    expect(webp.statusCode).toBe(200);
    expect(webp.headers["content-type"]).toContain("image/webp");
    expect(webp.headers["cache-control"]).toBe("public, max-age=0, must-revalidate");
    expect(webp.rawPayload.length).toBeGreaterThan(0);

    // original streams too
    const original = await app.inject({ method: "GET", url: `/media/${asset.id}` });
    expect(original.statusCode).toBe(200);
    expect(original.headers["content-type"]).toContain("image/png");
  });

  it("AC3 uploads a video → stored as-is, kind VIDEO, no variants", async () => {
    const res = await upload(multipart("clip.mp4", "video/mp4", MP4));
    expect(res.statusCode).toBe(201);
    const asset = res.json().asset;
    expect(asset.kind).toBe("VIDEO");
    expect(asset.variants).toEqual({});
    expect(asset.url).toBe(`http://localhost:4000/media/${asset.id}`);
  });

  it("T3.5 editor upload returns { assetId, kind, url } (proxied webp), admin-only", async () => {
    const file = multipart("inline.png", "image/png", await pngBytes(600, 400));

    // admin-only
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/admin/media/editor",
          headers: file.headers,
          payload: file.payload,
        })
      ).statusCode,
    ).toBe(401);

    const res = await app.inject({
      method: "POST",
      url: "/admin/media/editor",
      headers: { cookie: adminCookie, ...file.headers },
      payload: file.payload,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.kind).toBe("IMAGE");
    expect(body.url).toContain(`http://localhost:4000/media/${body.assetId}/webp/`);

    // disallowed type → 422 (octet-stream isn't an image, video, or an allowed document)
    const bad = multipart("x.bin", "application/octet-stream", Buffer.from("nope"));
    const badRes = await app.inject({
      method: "POST",
      url: "/admin/media/editor",
      headers: { cookie: adminCookie, ...bad.headers },
      payload: bad.payload,
    });
    expect(badRes.statusCode).toBe(422);
  });

  it("AC4 rejects a disallowed type with 422", async () => {
    const res = await upload(
      multipart("blob.bin", "application/octet-stream", Buffer.from("hello")),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("MEDIA_UNSUPPORTED");
  });

  it("AC6 lists (paginated, kind filter) and gets a single asset", async () => {
    await upload(multipart("a.png", "image/png", await pngBytes(400, 300)));
    await upload(multipart("b.mp4", "video/mp4", Buffer.concat([MP4, Buffer.from("second")])));

    const list = await app.inject({
      method: "GET",
      url: "/admin/media",
      headers: { cookie: adminCookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBe(2);

    const videos = await app.inject({
      method: "GET",
      url: "/admin/media?kind=VIDEO",
      headers: { cookie: adminCookie },
    });
    expect(videos.json().total).toBe(1);
    expect(videos.json().assets[0].kind).toBe("VIDEO");

    const id = videos.json().assets[0].id;
    const single = await app.inject({
      method: "GET",
      url: `/admin/media/${id}`,
      headers: { cookie: adminCookie },
    });
    expect(single.statusCode).toBe(200);
    expect(single.json().asset.id).toBe(id);
  });

  it("dedupes identical uploads to the same asset", async () => {
    const bytes = await pngBytes(500, 500);
    const first = await upload(multipart("x.png", "image/png", bytes));
    const second = await upload(multipart("y.png", "image/png", bytes));
    expect(second.json().asset.id).toBe(first.json().asset.id);
  });

  it("AC5 deletes an unreferenced asset (204) then 404s; blocks a referenced one (409)", async () => {
    const created = await upload(multipart("del.png", "image/png", await pngBytes(300, 300)));
    const id = created.json().asset.id;

    // referenced by an entry's data → delete blocked
    const type = await prisma.contentType.create({
      data: { key: "page", name: "Page", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "T", slug: "t", data: { hero: id } },
    });
    const blocked = await app.inject({
      method: "DELETE",
      url: `/admin/media/${id}`,
      headers: { cookie: adminCookie },
    });
    expect(blocked.statusCode).toBe(409);

    // remove the reference, then delete succeeds
    await prisma.entry.delete({ where: { id: entry.id } });
    const ok = await app.inject({
      method: "DELETE",
      url: `/admin/media/${id}`,
      headers: { cookie: adminCookie },
    });
    expect(ok.statusCode).toBe(204);

    const gone = await app.inject({ method: "GET", url: `/media/${id}` });
    expect(gone.statusCode).toBe(404);
  });
});
