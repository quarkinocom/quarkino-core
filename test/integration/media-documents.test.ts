import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

// In-memory S3 so nothing hits a real bucket (mirrors media-admin.test).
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
const { POLICY_KEY } = await import("../../src/services/media/policy-defaults.js");

// T18.2 — document uploads (RAW) gated by the admin-editable MIME policy, and the
// forced-attachment hardening of the /media proxy for RAW assets.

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

const pdfBytes = Buffer.from("%PDF-1.4\n%âãÏÓ\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

/**
 * Change the rules documents are accepted under.
 *
 * These were two global settings when this file was written (M18 T18.2); they
 * are the `default` upload policy now (M36 D36.4), which is what an operator
 * edits and what the enforcer reads. The ACs below are unchanged — a type
 * outside the rules is refused until somebody adds it, `*` accepts anything,
 * and a document past the cap is refused — only the place the rules live moved.
 */
async function setPolicy(patch: { allowedMimeTypes?: string[]; maxBytes?: number }) {
  await prisma.uploadPolicy.update({ where: { key: POLICY_KEY.Default }, data: patch });
}

describe("document uploads + proxy hardening (T18.2)", () => {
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

  const upload = (file: ReturnType<typeof multipart>) =>
    app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie: adminCookie, ...file.headers },
      payload: file.payload,
    });

  it("AC1: uploads a PDF as a RAW asset; the proxy serves it forced-attachment", async () => {
    const res = await upload(multipart("guide.pdf", "application/pdf", pdfBytes));
    expect(res.statusCode).toBe(201);
    const asset = res.json().asset;
    expect(asset.kind).toBe("RAW");
    expect(asset.mimeType).toBe("application/pdf");

    const proxied = await app.inject({ method: "GET", url: `/media/${asset.id}` });
    expect(proxied.statusCode).toBe(200);
    expect(proxied.headers["content-disposition"]).toBe('attachment; filename="guide.pdf"');
    expect(proxied.headers["x-content-type-options"]).toBe("nosniff");
    expect(proxied.headers["content-security-policy"]).toContain("default-src 'none'");
  });

  it("AC2: a type outside the policy is 422 until an admin adds it", async () => {
    const custom = multipart("x.bin", "application/x-custom", Buffer.from("hello"));
    expect((await upload(custom)).statusCode).toBe(422);

    await setPolicy({ allowedMimeTypes: ["application/pdf", "application/x-custom"] });
    const ok = await upload(multipart("y.bin", "application/x-custom", Buffer.from("hello2")));
    expect(ok.statusCode).toBe(201);
    expect(ok.json().asset.kind).toBe("RAW");
  });

  it("AC3: a `*` policy accepts any type (still RAW, still forced-attachment)", async () => {
    await setPolicy({ allowedMimeTypes: ["*"] });
    const res = await upload(
      multipart("anything.weird", "application/x-anything", Buffer.from("z")),
    );
    expect(res.statusCode).toBe(201);
    const proxied = await app.inject({ method: "GET", url: `/media/${res.json().asset.id}` });
    expect(proxied.headers["content-disposition"]).toContain("attachment");
  });

  it("AC4: a document over the max-bytes policy is rejected", async () => {
    await setPolicy({ maxBytes: 10 });
    const res = await upload(multipart("big.pdf", "application/pdf", Buffer.alloc(64, 1)));
    expect(res.statusCode).toBe(422);
  });

  it("AC5: an image is unchanged — served inline, no attachment disposition", async () => {
    const sharp = (await import("sharp")).default;
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const res = await upload(multipart("a.png", "image/png", png));
    expect(res.statusCode).toBe(201);
    expect(res.json().asset.kind).toBe("IMAGE");
    const proxied = await app.inject({ method: "GET", url: `/media/${res.json().asset.id}/webp` });
    expect(proxied.headers["content-disposition"]).toBeUndefined();
  });
});
