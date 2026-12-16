import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

// In-memory S3 (same shape the storage adapter expects).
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

// T12.5 — SVG icon upload (sanitized) served safely via the /media proxy.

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

describe("menu icon SVG upload (T12.5)", () => {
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

  const uploadSvg = (svg: string) => {
    const file = multipart("icon.svg", "image/svg+xml", Buffer.from(svg));
    return app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie: adminCookie, ...file.headers },
      payload: file.payload,
    });
  };

  it("sanitizes an uploaded SVG (strips script) and serves it as image/svg+xml under a strict CSP", async () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
      '<script>alert(1)</script><path d="M0 0h24v24H0z" onclick="x()"/></svg>';

    const res = await uploadSvg(dirty);
    expect(res.statusCode).toBe(201);
    const asset = res.json().asset;
    expect(asset.kind).toBe("SVG");
    expect(asset.mimeType).toBe("image/svg+xml");
    expect(asset.url).toBe(`http://localhost:4000/media/${asset.id}`);

    // the item can reference it as an icon
    const menu = await prisma.menu.create({ data: { slug: "header", name: "Header" } });
    const item = await app.inject({
      method: "POST",
      url: `/admin/menus/${menu.id}/items`,
      headers: { cookie: adminCookie },
      payload: { label: "Home", href: "/", iconAssetId: asset.id },
    });
    expect(item.statusCode).toBe(201);

    // proxy: sanitized bytes, svg content-type, locked-down CSP + nosniff
    const streamed = await app.inject({ method: "GET", url: `/media/${asset.id}` });
    expect(streamed.statusCode).toBe(200);
    expect(streamed.headers["content-type"]).toContain("image/svg+xml");
    expect(streamed.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(streamed.headers["x-content-type-options"]).toBe("nosniff");
    expect(streamed.body.toLowerCase()).not.toContain("<script");
    expect(streamed.body.toLowerCase()).not.toContain("onclick");
    expect(streamed.body).toContain("viewBox"); // case preserved
  });

  it("rejects an SVG carrying a DOCTYPE/ENTITY (XXE) with 400", async () => {
    const xxe =
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"><path/></svg>';
    expect((await uploadSvg(xxe)).statusCode).toBe(400);
  });
});
