import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

// In-memory S3 (mirrors media-documents.test) so nothing hits a real bucket.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string,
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
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("hello pdf")]);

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

describe("case documents (M22 T22.4)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function customer() {
    const u = await prisma.user.create({
      data: { email: `c-${Math.random().toString(36).slice(2)}@x.com`, role: "CUSTOMER" },
    });
    return { id: u.id, email: u.email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function caseFor(userId: string) {
    const type = await prisma.contentType.create({
      data: {
        key: `program-${Math.random().toString(36).slice(2)}`,
        name: "Program",
        kind: "COLLECTION",
        config: {
          case: {
            enabled: true,
            statuses: ["draft", "submitted"],
            initialStatus: "draft",
            requiredDocTypes: [{ key: "identity", label: "ID", required: true }],
          },
        },
      },
    });
    return prisma.case.create({
      data: {
        userId,
        contentTypeId: type.id,
        status: "draft",
        trackingCode: `CASE-${Math.random().toString(36).slice(2)}`,
        data: {},
      },
    });
  }

  const upload = (
    cookie: string,
    caseId: string,
    file: ReturnType<typeof multipart>,
    type = "identity",
  ) =>
    app.inject({
      method: "POST",
      url: `/me/cases/${caseId}/documents?type=${type}`,
      headers: { cookie, ...file.headers },
      payload: file.payload,
    });

  it("uploads a PDF (RAW, private), lists it with the checklist", async () => {
    const c = await customer();
    const kase = await caseFor(c.id);
    const res = await upload(c.cookie, kase.id, multipart("passport.pdf", "application/pdf", PDF));
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("pending");
    const docId = res.json().id as string;

    // the underlying asset is marked private
    const doc = await prisma.caseDocument.findUnique({ where: { id: docId } });
    const asset = await prisma.asset.findUnique({ where: { id: doc!.assetId } });
    expect(asset!.isPrivate).toBe(true);

    const list = await app.inject({
      method: "GET",
      url: `/me/cases/${kase.id}/documents`,
      headers: { cookie: c.cookie },
    });
    expect(list.json().documents.length).toBe(1);
    expect(list.json().checklist).toEqual([
      expect.objectContaining({ key: "identity", status: "pending", required: true }),
    ]);
  });

  it("rejects a disallowed MIME and a magic-byte mismatch (both 422 since M36)", async () => {
    const c = await customer();
    const kase = await caseFor(c.id);
    expect(
      (
        await upload(
          c.cookie,
          kase.id,
          multipart("x.bin", "application/x-custom", Buffer.from("hi")),
        )
      ).statusCode,
    ).toBe(422);
    // Declares PDF but the bytes aren't %PDF. 422 rather than the 400 this path
    // used to answer: since M36 T36.1c every upload path runs the same check
    // and returns the same status, which is what "the same file is accepted or
    // refused identically" means. The refusal itself is unchanged.
    expect(
      (
        await upload(
          c.cookie,
          kase.id,
          multipart("fake.pdf", "application/pdf", Buffer.from("not a pdf")),
        )
      ).statusCode,
    ).toBe(422);
  });

  it("a private case-document asset is NOT served by the public /media proxy", async () => {
    const c = await customer();
    const kase = await caseFor(c.id);
    const docId = (
      await upload(c.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF))
    ).json().id as string;
    const assetId = (await prisma.caseDocument.findUnique({ where: { id: docId } }))!.assetId;
    expect((await app.inject({ method: "GET", url: `/media/${assetId}` })).statusCode).toBe(404);
  });

  it("download requires a fresh single-use token; reuse → 410", async () => {
    const c = await customer();
    const kase = await caseFor(c.id);
    const docId = (
      await upload(c.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF))
    ).json().id as string;

    const mint = await app.inject({
      method: "POST",
      url: `/me/cases/${kase.id}/documents/${docId}/download-token`,
      headers: { cookie: c.cookie },
    });
    expect(mint.statusCode).toBe(201);
    const token = mint.json().token as string;

    const dl = await app.inject({
      method: "GET",
      url: `/me/cases/${kase.id}/documents/${docId}/download?token=${token}`,
      headers: { cookie: c.cookie },
    });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-disposition"]).toContain("attachment");
    // single-use: the same token again → 410
    const again = await app.inject({
      method: "GET",
      url: `/me/cases/${kase.id}/documents/${docId}/download?token=${token}`,
      headers: { cookie: c.cookie },
    });
    expect(again.statusCode).toBe(410);
    // a bogus token → 403
    const bogus = await app.inject({
      method: "GET",
      url: `/me/cases/${kase.id}/documents/${docId}/download?token=nope`,
      headers: { cookie: c.cookie },
    });
    expect(bogus.statusCode).toBe(403);
  });

  it("a token is bound to the minting IP (foreign IP → 403)", async () => {
    const c = await customer();
    const kase = await caseFor(c.id);
    const docId = (
      await upload(c.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF))
    ).json().id as string;
    const mint = await app.inject({
      method: "POST",
      url: `/me/cases/${kase.id}/documents/${docId}/download-token`,
      headers: { cookie: c.cookie, "x-forwarded-for": "203.0.113.9" },
      remoteAddress: "203.0.113.9",
    });
    const token = mint.json().token as string;
    // redeem from a different IP
    const dl = await app.inject({
      method: "GET",
      url: `/me/cases/${kase.id}/documents/${docId}/download?token=${token}`,
      headers: { cookie: c.cookie, "x-forwarded-for": "198.51.100.2" },
      remoteAddress: "198.51.100.2",
    });
    expect(dl.statusCode).toBe(403);
  });

  it("another user can't mint a token for or delete a foreign document (404)", async () => {
    const a = await customer();
    const b = await customer();
    const kase = await caseFor(a.id);
    const docId = (
      await upload(a.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF))
    ).json().id as string;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/me/cases/${kase.id}/documents/${docId}/download-token`,
          headers: { cookie: b.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/me/cases/${kase.id}/documents/${docId}`,
          headers: { cookie: b.cookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("owner can delete a pending doc; an admin reviews it (notify), and a non-cases admin is 403", async () => {
    const c = await customer();
    const kase = await caseFor(c.id);
    const docId = (
      await upload(c.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF))
    ).json().id as string;

    // an EDITOR (no cases:manage) can't review
    const editor = await prisma.user.create({
      data: { email: "ed@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const review = (cookie: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/cases/${kase.id}/documents/${docId}/review`,
        headers: { cookie },
        payload: { status: "approved" },
      });
    expect((await review(`access_token=${app.jwt.sign({ userId: editor.id })}`)).statusCode).toBe(
      403,
    );

    // a SUPPORT admin (has cases:manage) approves → notifies the owner
    const support = await prisma.user.create({
      data: { email: "sup@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const ok = await review(`access_token=${app.jwt.sign({ userId: support.id })}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe("approved");
    // The inbox row comes from the notification engine now (M41 T41.3b) and
    // `notify` is mocked here, so what this asserts is the EVENT and the id the
    // inbox row's `data` is built from.
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "case.document_reviewed",
      expect.objectContaining({ documentId: expect.any(String) }),
      expect.anything(),
    );

    // now that it's approved, the owner can't delete it
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/me/cases/${kase.id}/documents/${docId}`,
          headers: { cookie: c.cookie },
        })
      ).statusCode,
    ).toBe(403);
  });
});
