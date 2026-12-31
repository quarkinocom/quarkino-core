import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";

// Full-flow M3 close-out (T3.9): upload → attach to a content field → public
// read returns the proxied WebP URL → the /media proxy streams it → AND/OR
// content-list filtering. S3 is in-memory so CI never touches a real bucket.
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
          const err = new Error("NoSuchKey");
          err.name = "NoSuchKey";
          throw err;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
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

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("M3 full flow (T3.9)", () => {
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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  // --- the media library's list contract (#544 T544.3) ----------------------

  it("sorts the library by name, and refuses an undeclared sort", async () => {
    // Each upload needs DIFFERENT bytes: the media API de-duplicates by
    // checksum, so three identical images would become one asset and the sort
    // would have nothing to order.
    const upload = async (filename: string, fill: string) => {
      const bytes = await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${fill}"/></svg>`,
        ),
      )
        .png()
        .toBuffer();
      const file = multipart(filename, "image/png", bytes);
      const res = await app.inject({
        method: "POST",
        url: "/admin/media",
        headers: { cookie: adminCookie, ...file.headers },
        payload: file.payload,
      });
      expect(res.statusCode).toBe(201);
    };
    // Uploaded in an order that is neither alphabetical nor its reverse, so a
    // passing result cannot be an accident of insertion order.
    for (const [name, fill] of [
      ["cherry.png", "#c0392b"],
      ["apple.png", "#27ae60"],
      ["banana.png", "#f1c40f"],
    ] as const) {
      await upload(name, fill);
    }

    const sorted = await app.inject({
      method: "GET",
      url: "/admin/media?sort=name",
      headers: { cookie: adminCookie },
    });
    expect(sorted.statusCode).toBe(200);
    expect(sorted.json().assets.map((a: { originalName: string }) => a.originalName)).toEqual([
      "apple.png",
      "banana.png",
      "cherry.png",
    ]);
    expect(sorted.json().total).toBe(3);

    const refused = await app.inject({
      method: "GET",
      url: "/admin/media?sort=storageKey",
      headers: { cookie: adminCookie },
    });
    expect(refused.statusCode).toBe(400);
  });

  it("upload → attach to a content field → public read → proxy → AND/OR filter", async () => {
    // 1) admin uploads an image through the media API
    const png = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#0b3d91"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    const file = multipart("hero.png", "image/png", png);
    const uploaded = await app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie: adminCookie, ...file.headers },
      payload: file.payload,
    });
    expect(uploaded.statusCode).toBe(201);
    const assetId = uploaded.json().asset.id;

    // 2) a routable content type with an asset-backed image + a filterable field
    const featured = await prisma.contentFieldDefinition.create({
      data: { key: "featured_image", label: "Featured", type: "IMAGE" },
    });
    const category = await prisma.contentFieldDefinition.create({
      data: { key: "category", label: "Category", type: "TEXT" },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "lookbook",
        name: "Lookbook",
        kind: "COLLECTION",
        isRoutable: true,
        fields: {
          create: [
            { fieldId: featured.id, sortOrder: 0 },
            { fieldId: category.id, sortOrder: 1 },
          ],
        },
      },
    });

    const create = (slug: string, cat: string, withImage = true) =>
      app
        .inject({
          method: "POST",
          url: "/admin/entries",
          headers: { cookie: adminCookie },
          payload: {
            contentTypeId: type.id,
            title: slug,
            slug,
            data: { category: cat, ...(withImage ? { featured_image: { assetId } } : {}) },
          },
        })
        .then(async (r) => {
          await app.inject({
            method: "POST",
            url: `/admin/entries/${r.json().entry.id}/publish`,
            headers: { cookie: adminCookie },
          });
        });

    await create("spring", "bags");
    await create("winter", "shoes", false);

    // 3) public read resolves the media field to the proxied WebP URL
    const read = await app.inject({ method: "GET", url: "/content/lookbook/spring" });
    expect(read.statusCode).toBe(200);
    const url = read.json().fields.featured_image.url as string;
    expect(url).toContain(`http://localhost:4000/media/${assetId}/webp/`);

    // 4) the /media proxy streams the actual bytes revalidated: a variant's bytes can change behind its address (F-410)
    const streamed = await app.inject({ method: "GET", url: `/media/${assetId}/webp` });
    expect(streamed.statusCode).toBe(200);
    expect(streamed.headers["content-type"]).toContain("image/webp");
    expect(streamed.headers["cache-control"]).toBe("public, max-age=0, must-revalidate");
    expect(streamed.headers.etag).toBeTruthy();
    expect(streamed.rawPayload.length).toBeGreaterThan(0);

    // 5) AND/OR content-list filtering narrows the list
    const filter = encodeURIComponent(
      JSON.stringify({ field: "category", op: "eq", value: "bags" }),
    );
    const filtered = await app.inject({ method: "GET", url: `/content/lookbook?filter=${filter}` });
    expect(filtered.json().total).toBe(1);
    expect(filtered.json().entries[0].slug).toBe("spring");
  });
});
