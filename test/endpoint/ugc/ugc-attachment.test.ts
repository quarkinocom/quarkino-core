import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/** An in-memory bucket, so the upload path never reaches a real one. */
const store = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") store.set(key, command.input.Body as Buffer);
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
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");

/**
 * Endpoint QA for the UGC attachment upload (M30 T30.26 / issue #595, AC4).
 *
 * The upload happens BEFORE the post it will belong to exists, so for a window
 * the asset is owned by nobody's comment. Which of the two allow-lists refuses
 * a file, and who may later reference it, are the two questions here.
 */

let app: FastifyInstance;

const unique = () => Math.random().toString(36).slice(2, 10);

// Real magic bytes, because the sniff is one of the layers under test.
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("a small document")]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);
const CSV = Buffer.from("name,quantity\nbag,1\n");

const ATTACHING = {
  enabled: true,
  moderation: "auto",
  allowGuests: true,
  requireLogin: false,
  fields: { name: "required", email: "required", text: "required", attachment: "optional" },
};

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = `----qc${unique()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

async function ugcEntry(
  config: Prisma.InputJsonObject = ATTACHING,
  entry: Prisma.InputJsonObject = {},
) {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      config: { ugc: config },
    },
  });
  const row = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${unique()}`,
      status: "PUBLISHED",
      locale: "en",
      data: {},
      ...entry,
    },
  });
  return { typeKey: type.key, entry: row, slug: row.slug };
}

function upload(
  typeKey: string,
  slug: string,
  file: { name: string; mime: string; bytes: Buffer },
  cookie?: string,
  // Its own address per call by default, so the route's limit (F-085) is met
  // only where a test means to meet it.
  ip = `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
) {
  const part = multipart(file.name, file.mime, file.bytes);
  return app.inject({
    method: "POST",
    url: `/content/${typeKey}/${slug}/ugc-attachment`,
    remoteAddress: ip,
    headers: { ...part.headers, ...(cookie ? { cookie } : {}) },
    payload: part.payload,
  });
}

const GUEST_IDENTITY = { authorName: "Gus Guest", authorEmail: "gus@example.com" };

function comment(typeKey: string, slug: string, payload: Record<string, unknown>, cookie?: string) {
  return app.inject({
    method: "POST",
    url: `/content/${typeKey}/${slug}/comments`,
    remoteAddress: `10.${Math.floor(Math.random() * 255)}.0.1`,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  store.clear();
  vi.clearAllMocks();
});

describe("POST /content/{typeKey}/{slug}/ugc-attachment — two allow-lists, and an asset with no post yet", () => {
  it("S1 201 — a member uploads a PDF and is told only the id they will reference", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug } = await ugcEntry();

    const res = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      user.cookie,
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(Object.keys(res.json()).sort()).toEqual(["assetId", "mimeType", "originalName"]);
    expect(res.json().mimeType).toBe("application/pdf");
  });

  it("S2 201 — a DIFFERENT input: a guest uploads a CSV, and the asset belongs to no account", async () => {
    const { typeKey, slug } = await ugcEntry();

    const res = await upload(typeKey, slug, { name: "list.csv", mime: "text/csv", bytes: CSV });
    expect(res.statusCode, res.body).toBe(201);

    const asset = await prisma.asset.findFirstOrThrow({ where: { id: res.json().assetId } });
    expect(asset.createdById, "a guest upload has no account behind it").toBeNull();
  });

  it("S3 201 🔴 — the asset is private, RAW, owned, and the bytes actually reached the store", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug } = await ugcEntry();

    const res = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      user.cookie,
    );
    expect(res.statusCode, res.body).toBe(201);

    const asset = await prisma.asset.findFirstOrThrow({ where: { id: res.json().assetId } });
    expect(asset.isPrivate, "never served by the public media proxy until a post exposes it").toBe(
      true,
    );
    expect(asset.kind).toBe("RAW");
    expect(asset.createdById).toBe(user.id);
    expect(asset.sizeBytes).toBe(PDF.length);
    expect(
      [...store.values()].some((b) => b.equals(PDF)),
      "the bytes reached the bucket",
    ).toBe(true);
  });

  it("S4 201 🔴 — the uploader then references it, and the post row carries the link (AC4)", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug } = await ugcEntry();

    const uploaded = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      user.cookie,
    );
    const assetId = uploaded.json().assetId;

    const posted = await comment(
      typeKey,
      slug,
      { bodySource: "See attached.", attachmentAssetId: assetId },
      user.cookie,
    );
    expect(posted.statusCode, posted.body).toBe(201);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: posted.json().id } });
    expect(row.attachmentAssetId, "the asset is linked to the item it was uploaded for").toBe(
      assetId,
    );
    // And the id is not published back — the attachment is not part of the DTO.
    expect(posted.body).not.toContain(assetId);
  });

  it("S5 403 🔴 — a second member cannot attach the first member's upload (AC4)", async () => {
    const owner = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const stranger = await asUser(app, { firstName: "Bob", lastName: "Kay" });
    const { typeKey, slug, entry } = await ugcEntry();

    const uploaded = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      owner.cookie,
    );
    const assetId = uploaded.json().assetId;

    const stolen = await comment(
      typeKey,
      slug,
      { bodySource: "Mine now.", attachmentAssetId: assetId },
      stranger.cookie,
    );
    expectError(stolen, 403);
    expect(
      await prisma.ugcPost.count({ where: { entryId: entry.id } }),
      "a refused reference must not leave a post behind",
    ).toBe(0);
  });

  it("S6 403 🔴 — a GUEST cannot attach a member's upload (#898, one of two unowned sides)", async () => {
    // `if (actor.userId && asset.createdById && …)` — a guest has no `userId`,
    // so the ownership check was skipped ENTIRELY and any private asset id in
    // the instance could be referenced from a guest comment. Both operands were
    // conditional and each condition was a door; S6b below is the other one.
    const owner = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug } = await ugcEntry();

    const uploaded = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      owner.cookie,
    );
    const stolen = await comment(typeKey, slug, {
      bodySource: "Not mine.",
      attachmentAssetId: uploaded.json().assetId,
      ...GUEST_IDENTITY,
    });
    expectError(stolen, 403);
  });

  it("S6b 403 🔴 — and a MEMBER cannot claim a guest's upload, which is the other side (#898)", async () => {
    // `asset.createdById` is null for a guest upload, so the comparison never
    // ran and any member could claim it. The rule is symmetric now: the actor
    // who uploaded is the actor who may reference, and "nobody" is an actor.
    const { typeKey, slug, entry } = await ugcEntry();
    const uploaded = await upload(typeKey, slug, {
      name: "receipt.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });
    expect(uploaded.statusCode, uploaded.body.slice(0, 160)).toBe(201);

    const member = await asUser(app, { firstName: "Bob", lastName: "Kay" });
    const stolen = await comment(
      typeKey,
      slug,
      { bodySource: "Mine now.", attachmentAssetId: uploaded.json().assetId },
      member.cookie,
    );
    expectError(stolen, 403);
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it("S6c 403 🔴 — an attachment uploaded for ANOTHER entry cannot be referenced here (#910)", async () => {
    // The actor is identical on both sides, so only the intent can refuse this
    // — which is what makes it a measurement of the entry binding rather than
    // of the ownership rule S5 and S6 already cover.
    const owner = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const elsewhere = await ugcEntry();
    const here = await ugcEntry();

    const uploaded = await upload(
      elsewhere.typeKey,
      elsewhere.slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      owner.cookie,
    );
    const misplaced = await comment(
      here.typeKey,
      here.slug,
      { bodySource: "Wrong entry.", attachmentAssetId: uploaded.json().assetId },
      owner.cookie,
    );
    expectError(misplaced, 403);
    expect(await prisma.ugcPost.count({ where: { entryId: here.entry.id } })).toBe(0);
  });

  it("S6d 403 🔴 — an attachment is single-use, and the post that used it keeps it (#910)", async () => {
    const owner = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug, entry } = await ugcEntry();
    const uploaded = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      owner.cookie,
    );
    const assetId = uploaded.json().assetId;

    const first = await comment(
      typeKey,
      slug,
      { bodySource: "See attached.", attachmentAssetId: assetId },
      owner.cookie,
    );
    expect(first.statusCode, first.body.slice(0, 200)).toBe(201);

    const again = await comment(
      typeKey,
      slug,
      { bodySource: "And again.", attachmentAssetId: assetId },
      owner.cookie,
    );
    expectError(again, 403);
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("S7 422 — the type's own MIME list refuses first, naming the type it refused", async () => {
    const { typeKey, slug } = await ugcEntry({ ...ATTACHING, attachmentMime: ["application/pdf"] });

    const res = await upload(typeKey, slug, { name: "shot.png", mime: "image/png", bytes: PNG });
    expectError(res, 422, "MEDIA_UNSUPPORTED");
    expect(await prisma.asset.count(), "nothing is stored on a refusal").toBe(0);
    // WHICH list refused matters: the policy would refuse this file too, with
    // the same 422 and the same code. Both messages name the type, so the
    // wording is the only thing that separates them.
    expect(res.json().error.message, "the per-TYPE list, not the policy's").toBe(
      "Attachment type not allowed: image/png",
    );
  });

  it("S8 422 — with no per-type list, the POLICY's allow-list is what refuses", async () => {
    // `ugc_attachment` allows documents only, so a PNG never reaches the store
    // even though this type sets no list of its own. Note `text/plain` IS on
    // that list — a .txt "disallowed type" fixture would pass for no reason.
    const { typeKey, slug } = await ugcEntry(ATTACHING);

    const res = await upload(typeKey, slug, { name: "shot.png", mime: "image/png", bytes: PNG });
    expectError(res, 422, "MEDIA_UNSUPPORTED");
    expect(await prisma.asset.count()).toBe(0);
    // The policy carries a MIME list AND a kind list, and a PNG fails both. The
    // message is what says which one answered — without it, deleting either
    // leaves this scenario green.
    expect(res.json().error.message, "the policy's MIME list is what refused").toBe(
      'Files of type "image/png" are not accepted here.',
    );
  });

  it("S9 422 🔴 — the size cap belongs to the policy, proved against a policy built for it", async () => {
    const policy = await prisma.uploadPolicy.create({
      data: {
        key: `tiny-${unique()}`,
        name: "A very small attachment",
        minFiles: 0,
        maxFiles: 1,
        maxBytes: 32,
        allowedMimeTypes: ["application/pdf"],
        allowedKinds: ["RAW"],
        isPrivate: true,
      },
    });
    const { typeKey, slug } = await ugcEntry({ ...ATTACHING, uploadPolicyKey: policy.key });

    const oversize = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200, 0x20)]);
    const res = await upload(typeKey, slug, {
      name: "big.pdf",
      mime: "application/pdf",
      bytes: oversize,
    });
    expectError(res, 422, "MEDIA_TOO_LARGE");
    expect(await prisma.asset.count()).toBe(0);

    const small = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("tiny")]);
    const ok = await upload(typeKey, slug, {
      name: "small.pdf",
      mime: "application/pdf",
      bytes: small,
    });
    expect(ok.statusCode, "the same policy accepts what fits").toBe(201);
  });

  it("S10 422 — PNG bytes declared as a PDF: the sniff catches what neither list would", async () => {
    const { typeKey, slug } = await ugcEntry(ATTACHING);
    const res = await upload(typeKey, slug, {
      name: "trojan.pdf",
      mime: "application/pdf",
      bytes: PNG,
    });
    expectError(res, 422, "MEDIA_UNSUPPORTED");
    expect(await prisma.asset.count()).toBe(0);

    // The status and the code are NOT enough here. Disabling the byte check
    // leaves this same 422 `MEDIA_UNSUPPORTED`, because the sniffed `image/png`
    // then fails the allow-list instead — a different rule with an identical
    // answer. The refusal has to be distinguishable, so the message is asserted.
    expect(res.json().error.message, "the sniff's refusal, not the allow-list's").toContain(
      "do not match the type it claims",
    );
    const byList = await upload(typeKey, slug, { name: "shot.png", mime: "image/png", bytes: PNG });
    expect(byList.json().error.message, "and the two refusals do not read alike").not.toBe(
      res.json().error.message,
    );
  });

  it("S11 400 — a multipart body with no file part at all", async () => {
    const { typeKey, slug } = await ugcEntry(ATTACHING);
    const boundary = `----qc${unique()}`;
    const res = await app.inject({
      method: "POST",
      url: `/content/${typeKey}/${slug}/ugc-attachment`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nno file here\r\n--${boundary}--\r\n`,
      ),
    });
    expectError(res, 400);
  });

  it("S12 400 — a type whose matrix collects no attachment says so", async () => {
    const { typeKey, slug } = await ugcEntry({
      ...ATTACHING,
      fields: { name: "required", email: "required", text: "required" },
    });
    const res = await upload(typeKey, slug, {
      name: "receipt.pdf",
      mime: "application/pdf",
      bytes: PDF,
    });
    expectError(res, 400);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("S13 401/403 — the upload inherits the POSTER's plan, not a rule of its own", async () => {
    const login = await ugcEntry({ ...ATTACHING, requireLogin: true });
    expectError(
      await upload(login.typeKey, login.slug, {
        name: "r.pdf",
        mime: "application/pdf",
        bytes: PDF,
      }),
      401,
    );

    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const closed = await ugcEntry({ ...ATTACHING, submitActive: false });
    expectError(
      await upload(
        closed.typeKey,
        closed.slug,
        { name: "r.pdf", mime: "application/pdf", bytes: PDF },
        user.cookie,
      ),
      403,
    );
    expect(await prisma.asset.count()).toBe(0);
  });

  it("S13b 404 🔒 — with comments and reviews both off there is nothing to attach to (F-085)", async () => {
    const { typeKey, slug } = await ugcEntry(ATTACHING);
    const file = { name: "r.pdf", mime: "application/pdf", bytes: PDF };
    await setFeature("comments", false);
    await setFeature("reviews", false);
    expectError(await upload(typeKey, slug, file), 404);
    expect(await prisma.asset.count()).toBe(0);

    // Either one on is enough: an attachment rides on a comment or a review.
    await setFeature("reviews", true);
    expect((await upload(typeKey, slug, file)).statusCode).toBe(201);
  });

  it("S13c 429 🔒 — the upload has a limit of its own (F-085)", async () => {
    const { typeKey, slug } = await ugcEntry(ATTACHING);
    const file = { name: "r.pdf", mime: "application/pdf", bytes: PDF };
    const ip = "10.85.0.1";
    const codes: number[] = [];
    for (let n = 0; n < 21; n += 1)
      codes.push((await upload(typeKey, slug, file, undefined, ip)).statusCode);
    expect(codes.slice(0, 20).every((code) => code === 201)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  it("S14 404 — unknown type, unknown slug, a non-UGC type, a draft entry", async () => {
    const { typeKey, slug } = await ugcEntry(ATTACHING);
    const file = { name: "r.pdf", mime: "application/pdf", bytes: PDF };
    expectError(await upload(`nope-${unique()}`, slug, file), 404);
    expectError(await upload(typeKey, `nope-${unique()}`, file), 404);

    const plain = await prisma.contentType.create({
      data: { key: `plain-${unique()}`, name: "Plain", kind: "COLLECTION", config: {} },
    });
    const plainEntry = await prisma.entry.create({
      data: {
        contentTypeId: plain.id,
        title: "No UGC",
        slug: `no-ugc-${unique()}`,
        status: "PUBLISHED",
        locale: "en",
        data: {},
      },
    });
    expectError(await upload(plain.key, plainEntry.slug, file), 404);

    const draft = await ugcEntry(ATTACHING, { status: "DRAFT" });
    expectError(await upload(draft.typeKey, draft.slug, file), 404);
  });

  it("S15 201 🔴 — the answer names no storage location, and the audit row names the entry", async () => {
    const user = await asUser(app, { firstName: "Ann", lastName: "Ling" });
    const { typeKey, slug, entry } = await ugcEntry();

    const res = await upload(
      typeKey,
      slug,
      { name: "receipt.pdf", mime: "application/pdf", bytes: PDF },
      user.cookie,
    );
    expect(res.statusCode, res.body).toBe(201);

    const asset = await prisma.asset.findFirstOrThrow({ where: { id: res.json().assetId } });
    for (const [what, secret] of [
      ["the storage key", asset.storageKey],
      ["the caller's address", user.email],
    ] as const) {
      if (secret) expect(res.body, `${what} reached the response`).not.toContain(secret);
    }
    expectNoPii(res.json());

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "ugc.attachment_uploaded" },
    });
    expect(audit.targetId).toBe(asset.id);
    expect((audit.metadata as { entryId?: string }).entryId).toBe(entry.id);
  });
});
