import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

/**
 * A sold or mailed download link follows the FILE, not the position (F-186).
 *
 * An album's items are found by index and the index moves when the album is
 * reordered, so a link minted for one file served another. The claim is made where
 * the buyer is: the bytes that come back after the reorder.
 */
// In-memory S3 so a token download streams real bytes.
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
          const e = new Error("NoSuchKey");
          e.name = "NoSuchKey";
          throw e;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
      }
      return {};
    }
  }
  const cmd = (t: string) =>
    class {
      __type = t;
      constructor(public input: Record<string, unknown>) {}
    };
  return {
    S3Client,
    PutObjectCommand: cmd("put"),
    GetObjectCommand: cmd("get"),
    DeleteObjectCommand: cmd("delete"),
  };
});

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Mock notify() so we can read the emailed download link (and assert it fired).
const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: notifyMock }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----boundary" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("album download links after a reorder (F-186)", () => {
  let app: FastifyInstance;
  let assets: { a: string; b: string };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    notifyMock.mockClear();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const upload = async (name: string, text: string) => {
      const file = multipart(name, "application/pdf", Buffer.from(text));
      const up = await app.inject({
        method: "POST",
        url: "/admin/media",
        headers: { cookie, ...file.headers },
        payload: file.payload,
      });
      return up.json().asset.id as string;
    };
    assets = { a: await upload("a.pdf", "%PDF file A"), b: await upload("b.pdf", "%PDF file B") };

    const lead = await prisma.contentFieldDefinition.create({
      data: {
        key: "gated",
        label: "gated",
        type: "ALBUM",
        config: { assetKind: "RAW", access: "lead" },
      },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "guide",
        name: "Guide",
        kind: "COLLECTION",
        isRoutable: true,
        fields: { create: [{ fieldId: lead.id, sortOrder: 0 }] },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Report",
        slug: "report",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: { gated: [{ assetId: assets.a }, { assetId: assets.b }] },
      },
    });
  });

  const mint = async (itemIndex: number) => {
    const res = await app.inject({
      method: "POST",
      url: "/content/guide/report/albums/gated/lead",
      payload: { email: "a@b.com", consent: true, itemIndex },
    });
    expect(res.statusCode).toBe(200);
    const call = notifyMock.mock.calls.filter((c) => c[0] === "content.gated_download").at(-1);
    return (call?.[1] as { downloadUrl: string }).downloadUrl.replace("http://localhost:4000", "");
  };
  const reorder = () =>
    prisma.entry.updateMany({
      where: { slug: "report" },
      data: { data: { gated: [{ assetId: assets.b }, { assetId: assets.a }] } },
    });

  it("🔴 F-186: a link for file A still opens file A after the album is reordered", async () => {
    const link = await mint(0);
    expect((await prisma.downloadGrant.findFirstOrThrow()).assetId).toBe(assets.a);

    await reorder();

    const res = await app.inject({ method: "GET", url: link });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("file A");
    expect(res.body).not.toContain("file B");
  });

  it("F-186: a link for a file that has left the album is not found, and stays unspent", async () => {
    const link = await mint(0);
    await prisma.entry.updateMany({
      where: { slug: "report" },
      data: { data: { gated: [{ assetId: assets.b }] } },
    });

    const res = await app.inject({ method: "GET", url: link });
    expect(res.statusCode).toBe(404);
    expect((await prisma.downloadGrant.findFirstOrThrow()).usedAt).toBeNull();
  });

  it("🔴 F-186: a bought link opens the new edition when the seller replaces the file", async () => {
    const link = await mint(0);
    const order = await prisma.order.create({
      data: {
        orderNumber: "ORD-1",
        email: "a@b.com",
        organizationId: "org_root",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
        consentDocVersion: "1.0",
        consentAcceptedAt: new Date(),
      },
    });
    await prisma.downloadGrant.updateMany({ data: { orderId: order.id } });
    await prisma.entry.updateMany({
      where: { slug: "report" },
      data: { data: { gated: [{ assetId: assets.b }] } },
    });

    const res = await app.inject({ method: "GET", url: link });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toContain("file B");
  });

  it("F-186: a link for file A does not open file B by changing the position in the address", async () => {
    const link = await mint(0);
    const other = link.replace("/gated/0/download", "/gated/1/download");
    expect(other).not.toBe(link);

    const res = await app.inject({ method: "GET", url: other });
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("file B");
  });

  it("F-186: a grant minted before the asset was recorded is still matched by position", async () => {
    const link = await mint(0);
    await prisma.downloadGrant.updateMany({ data: { assetId: null } });

    const res = await app.inject({ method: "GET", url: link });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("file A");
  });

  it("🔴 F-372: a withdrawn link answers 'withdrawn', not 'already used', and is not spent", async () => {
    const link = await mint(0);
    await prisma.downloadGrant.updateMany({ data: { revokedAt: new Date() } });

    const res = await app.inject({ method: "GET", url: link });
    expect(res.statusCode).toBe(410);
    expect(res.json().error.messageKey ?? res.json().messageKey ?? res.body).toContain(
      "album.link_revoked",
    );
    expect((await prisma.downloadGrant.findFirstOrThrow()).usedCount).toBe(0);
  });
});
