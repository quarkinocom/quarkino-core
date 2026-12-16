import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { InjectBody } from "../helpers/http.js";
import type { FastifyInstance } from "fastify";
import { ugcAttachmentIntent } from "../../src/services/media/asset-intent.js";

// In-memory S3 so the attachment-upload path never hits a real bucket.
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

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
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

const REVIEW_CONFIG = {
  enabled: true,
  moderation: "manual",
  rating: { enabled: true, scale: 5, required: true },
  maxDepth: 2,
  allowUserReplies: true,
  editWindowMinutes: 15,
  fields: { name: "required", email: "required", text: "required", attachment: "optional" },
};

describe("ugc authoring (T24.3)", () => {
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

  async function member() {
    const u = await prisma.user.create({
      data: {
        email: `m-${Math.random().toString(36).slice(2)}@x.com`,
        firstName: "Jane",
        lastName: "Roe",
        role: "CUSTOMER",
      },
    });
    return { id: u.id, email: u.email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  // `Prisma.InputJsonObject` rather than `Record<string, unknown>`: a Json
  // column will not take `undefined` as a property value, and the looser type
  // says it will.
  async function ugcEntry(config: Prisma.InputJsonObject = REVIEW_CONFIG) {
    const type = await prisma.contentType.create({
      data: {
        key: `product-${Math.random().toString(36).slice(2)}`,
        name: "Product",
        kind: "COLLECTION",
        config: { ugc: config },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A bag",
        slug: `bag-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    return { type, entry };
  }

  // A fresh source IP per call so the per-route rate limit (shared in-memory
  // across this file) never bleeds between unrelated posting tests.
  const randomIp = () =>
    `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;
  const post = (
    typeKey: string,
    slug: string,
    kind: "comments" | "reviews",
    body: InjectBody,
    cookie?: string,
  ) =>
    app.inject({
      method: "POST",
      url: `/content/${typeKey}/${slug}/${kind}`,
      remoteAddress: randomIp(),
      ...(cookie ? { headers: { cookie } } : {}),
      payload: body,
    });

  it("a member's identity is taken from the account; the post is PENDING; ops is alerted", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();
    const res = await post(
      type.key,
      entry.slug,
      "reviews",
      { bodySource: "Great bag", rating: 5 },
      user.cookie,
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe("PENDING");
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.submitted.ops",
      expect.objectContaining({ kind: "review" }),
      expect.anything(),
    );
    const row = await prisma.ugcPost.findFirst({ where: { entryId: entry.id } });
    expect(row?.authorName).toBe("Jane Roe"); // never re-asked
    expect(row?.authorEmail).toBe(user.email);
  });

  it("a guest missing a required matrix field → 422", async () => {
    const { type, entry } = await ugcEntry({
      ...REVIEW_CONFIG,
      rating: { enabled: false, scale: 5, required: false },
    });
    const res = await post(type.key, entry.slug, "comments", {
      bodySource: "hi",
      authorName: "Guest",
      // authorEmail omitted, but email is required
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().details ?? res.json().errors ?? res.json()).toBeTruthy();
  });

  it("requireLogin + unauthenticated → 401", async () => {
    const { type, entry } = await ugcEntry({
      enabled: true,
      requireLogin: true,
      fields: { text: "required" },
    });
    const res = await post(type.key, entry.slug, "comments", { bodySource: "hi" });
    expect(res.statusCode).toBe(401);
  });

  it("a review rating out of range → 422; a second review by the same user → 409", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();
    const bad = await post(
      type.key,
      entry.slug,
      "reviews",
      { bodySource: "x", rating: 9 },
      user.cookie,
    );
    expect(bad.statusCode).toBe(422);

    const ok = await post(
      type.key,
      entry.slug,
      "reviews",
      { bodySource: "good", rating: 4 },
      user.cookie,
    );
    expect(ok.statusCode).toBe(201);
    const dup = await post(
      type.key,
      entry.slug,
      "reviews",
      { bodySource: "again", rating: 3 },
      user.cookie,
    );
    expect(dup.statusCode).toBe(409);
  });

  it("threading respects maxDepth; a reply is blocked when allowUserReplies is false", async () => {
    const { type, entry } = await ugcEntry({
      enabled: true,
      moderation: "auto",
      maxDepth: 2,
      allowUserReplies: true,
      fields: { text: "required" },
    });
    const user = await member();
    const root = (
      await post(type.key, entry.slug, "comments", { bodySource: "root" }, user.cookie)
    ).json();
    const reply = await post(
      type.key,
      entry.slug,
      "comments",
      { bodySource: "reply", parentId: root.id },
      user.cookie,
    );
    expect(reply.statusCode).toBe(201);
    const tooDeep = await post(
      type.key,
      entry.slug,
      "comments",
      { bodySource: "deeper", parentId: reply.json().id },
      user.cookie,
    );
    expect(tooDeep.statusCode).toBe(400);

    const noReplies = await ugcEntry({
      enabled: true,
      moderation: "auto",
      allowUserReplies: false,
      fields: { text: "required" },
    });
    const r = (
      await post(
        noReplies.type.key,
        noReplies.entry.slug,
        "comments",
        { bodySource: "r" },
        user.cookie,
      )
    ).json();
    const blocked = await post(
      noReplies.type.key,
      noReplies.entry.slug,
      "comments",
      { bodySource: "reply", parentId: r.id },
      user.cookie,
    );
    expect(blocked.statusCode).toBe(403);
  });

  it("sanitizes the body on the way in (no script survives)", async () => {
    const { type, entry } = await ugcEntry({
      enabled: true,
      moderation: "auto",
      fields: { text: "required" },
    });
    const user = await member();
    const res = await post(
      type.key,
      entry.slug,
      "comments",
      { bodySource: "<p>ok</p><script>alert(1)</script>", bodyFormat: "html" },
      user.cookie,
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().bodyHtml).not.toContain("<script");
    expect(res.json().bodyHtml).toContain("<p>ok</p>");
  });

  it("GET /me/ugc lists the caller's own posts across statuses", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();
    await post(type.key, entry.slug, "reviews", { bodySource: "one", rating: 5 }, user.cookie);
    const res = await app.inject({
      method: "GET",
      url: "/me/ugc",
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
    expect(res.json().items[0].bodySource).toBe("one");
  });

  it("edit is allowed while pending; a foreign id → 404; a closed window → 409", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();
    const created = (
      await post(type.key, entry.slug, "reviews", { bodySource: "v1", rating: 5 }, user.cookie)
    ).json();

    const edited = await app.inject({
      method: "PATCH",
      url: `/me/ugc/${created.id}`,
      headers: { cookie: user.cookie },
      payload: { bodySource: "v2" },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().bodySource).toBe("v2");

    const stranger = await member();
    const foreign = await app.inject({
      method: "PATCH",
      url: `/me/ugc/${created.id}`,
      headers: { cookie: stranger.cookie },
      payload: { bodySource: "hax" },
    });
    expect(foreign.statusCode).toBe(404);

    // A zero-length edit window closes editing immediately.
    const noEdit = await ugcEntry({
      enabled: true,
      editWindowMinutes: 0,
      fields: { text: "required" },
    });
    const p = (
      await post(noEdit.type.key, noEdit.entry.slug, "comments", { bodySource: "x" }, user.cookie)
    ).json();
    const closed = await app.inject({
      method: "PATCH",
      url: `/me/ugc/${p.id}`,
      headers: { cookie: user.cookie },
      payload: { bodySource: "y" },
    });
    expect(closed.statusCode).toBe(409);
  });

  it("DELETE /me/ugc/:id soft-deletes an own post", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();
    const created = (
      await post(type.key, entry.slug, "reviews", { bodySource: "bye", rating: 5 }, user.cookie)
    ).json();
    const del = await app.inject({
      method: "DELETE",
      url: `/me/ugc/${created.id}`,
      headers: { cookie: user.cookie },
    });
    expect(del.statusCode).toBe(204);
    const row = await prisma.ugcPost.findUnique({ where: { id: created.id } });
    expect(row?.deletedAt).not.toBeNull();
  });

  it("an attachment must be a private asset; a public asset is rejected", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();
    const publicAsset = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k-${Math.random()}`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "r.pdf",
        checksum: `c-${Math.random()}`,
        isPrivate: false,
      },
    });
    const rejected = await post(
      type.key,
      entry.slug,
      "reviews",
      { bodySource: "with file", rating: 5, attachmentAssetId: publicAsset.id },
      user.cookie,
    );
    expect(rejected.statusCode).toBe(400);

    const privateAsset = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k-${Math.random()}`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "r.pdf",
        checksum: `c-${Math.random()}`,
        isPrivate: true,
        createdById: user.id,
        // This row is built by hand rather than uploaded, so it has to satisfy every OTHER
        // precondition for the assertion to be about the one this test names. Since #910 an
        // attachment must also carry the intent it was uploaded for (an asset uploaded for one
        // entry cannot be attached to another) — without it the accepted case is refused for a
        // reason this test is not measuring. `ugc-attachment.test.ts` covers the intent itself.
        uploadIntent: ugcAttachmentIntent(entry.id),
      },
    });
    const accepted = await post(
      type.key,
      entry.slug,
      "reviews",
      { bodySource: "with file", rating: 5, attachmentAssetId: privateAsset.id },
      user.cookie,
    );
    expect(accepted.statusCode).toBe(201);
  });

  it("attachment upload: a disallowed MIME → 422; a valid file → a private asset", async () => {
    const { type, entry } = await ugcEntry();
    const user = await member();

    const bad = multipart("x.exe", "application/x-msdownload", Buffer.from("MZ"));
    const rejected = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/ugc-attachment`,
      headers: { ...bad.headers, cookie: user.cookie },
      payload: bad.payload,
    });
    expect(rejected.statusCode).toBe(422);

    const good = multipart("cv.pdf", "application/pdf", PDF);
    const ok = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/ugc-attachment`,
      headers: { ...good.headers, cookie: user.cookie },
      payload: good.payload,
    });
    expect(ok.statusCode).toBe(201);
    const asset = await prisma.asset.findUnique({ where: { id: ok.json().assetId } });
    expect(asset?.isPrivate).toBe(true);
  });
});
