import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

// In-memory S3 (mirrors media-admin.test) so the download actually streams bytes.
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

// T18.4 — the gated album download endpoint: public / members access, forced
// attachment, 404 misses, no IDOR.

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

describe("gated album download (T18.4)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let customerCookie: string;
  let assetId: string;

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
    const customer = await prisma.user.create({ data: { email: "c@example.com" } });
    customerCookie = `access_token=${app.jwt.sign({ userId: customer.id })}`;

    // Upload a real PDF so its bytes exist in the mocked store.
    const file = multipart("m.pdf", "application/pdf", Buffer.from("%PDF-1.4 body"));
    const up = await app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie: adminCookie, ...file.headers },
      payload: file.payload,
    });
    assetId = up.json().asset.id;

    // A content type carrying a public, a members, and a lead album.
    const mk = (key: string, access: string) =>
      prisma.contentFieldDefinition.create({
        data: { key, label: key, type: "ALBUM", config: { assetKind: "RAW", access } },
      });
    const pub = await mk("pub_docs", "public");
    const mem = await mk("mem_docs", "members");
    const lead = await mk("lead_docs", "lead");
    const type = await prisma.contentType.create({
      data: {
        key: "guide",
        name: "Guide",
        kind: "COLLECTION",
        isRoutable: true,
        fields: {
          create: [
            { fieldId: pub.id, sortOrder: 0 },
            { fieldId: mem.id, sortOrder: 1 },
            { fieldId: lead.id, sortOrder: 2 },
          ],
        },
      },
    });
    const albums = {
      pub_docs: [{ assetId, title: "Public" }],
      mem_docs: [{ assetId, title: "Members" }],
      lead_docs: [{ assetId, title: "Lead" }],
    };
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Setup",
        slug: "setup",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: albums,
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Draft",
        slug: "draft",
        status: "DRAFT",
        data: albums,
      },
    });
  });

  const dl = (path: string, cookie?: string) =>
    app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });

  it("AC1: a public album item downloads for a guest, forced-attachment", async () => {
    const res = await dl("/content/guide/setup/albums/pub_docs/0/download");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="m.pdf"');
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.rawPayload.length).toBeGreaterThan(0);
  });

  /**
   * ⚠️ THIS ASSERTION CHANGED IN M48 T48.2b, deliberately.
   *
   * It used to read "401 for a guest, 200 for a logged-in customer", because
   * until M48 the `members` tier checked only that somebody was SIGNED IN.
   * There was no membership for it to mean anything else — the breakdown's
   * "the `members` tier cannot currently mean anything" was literally true of
   * this branch.
   *
   * Now a `members` album requires the `album.download` entitlement. A guest
   * still gets 401, because "sign in" is actionable and the album's existence
   * is already public. A signed-in NON-member gets 404 rather than 403: a
   * refusal that confirms the file is there tells them exactly what to buy,
   * and the entry itself is public.
   *
   * The 200 case now needs an actual member, and lives in
   * `content-gating.test.ts` beside the other entitlement assertions.
   */
  it("AC2: a members album is 401 for a guest and 404 for a non-member", async () => {
    expect((await dl("/content/guide/setup/albums/mem_docs/0/download")).statusCode).toBe(401);
    const refused = await dl("/content/guide/setup/albums/mem_docs/0/download", customerCookie);
    expect(refused.statusCode).toBe(404);
    // Byte-identical to the 404 for a field that does not exist, above.
    expect(refused.headers["content-disposition"]).toBeUndefined();
  });

  it("AC3: unknown field, bad index, non-album, or a draft entry → 404", async () => {
    expect((await dl("/content/guide/setup/albums/nope/0/download")).statusCode).toBe(404);
    expect((await dl("/content/guide/setup/albums/pub_docs/9/download")).statusCode).toBe(404);
    expect((await dl("/content/guide/draft/albums/pub_docs/0/download")).statusCode).toBe(404);
    expect((await dl("/content/unknown/setup/albums/pub_docs/0/download")).statusCode).toBe(404);
  });

  it("AC4: no IDOR — a wrong slug for the same type can't fetch the file", async () => {
    expect((await dl("/content/guide/ghost/albums/pub_docs/0/download")).statusCode).toBe(404);
  });

  it("AC5: a lead album without a valid token is denied (401)", async () => {
    expect((await dl("/content/guide/setup/albums/lead_docs/0/download")).statusCode).toBe(401);
  });
});
