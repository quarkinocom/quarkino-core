import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const stores = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/lib/storage/s3-storage.js")>();
  return {
    ...real,
    storageForTarget: (name: string | null) => {
      const key = name || real.envBaseLocation();
      if (!stores.has(key)) stores.set(key, memoryStorage(key));
      return stores.get(key) as MediaStorage;
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asAdmin } = await import("../../helpers/actors.js");
const { storageForTarget } = await import("../../../src/lib/storage/s3-storage.js");
const { resetPrivateLinkKeyForTests } =
  await import("../../../src/services/media/private-link.service.js");
const { assetIntent, ASSET_INTENT_KIND } =
  await import("../../../src/services/media/asset-intent.js");

/**
 * A person opens their own private files (#178, decision 1).
 *
 *   P1. 🔒 401 without a session.
 *   P2. 🔴 the uploader, through an upload door, mints a link that serves the
 *       bytes; neither the mint nor the download writes an audit row (decision 3).
 *   P3. 🔴 another person's file is the same 404 as one that does not exist.
 *   P4. 🔴 a file of theirs attached to somebody else's record is 404, and a
 *       link minted before it was attached stops working.
 *   P5. 🔴 a file uploaded to the library, with no upload door, is not theirs.
 *   P6. their own post and their own profile do not take it away.
 *   P7. a public file, a door of its own and an unknown cut are refused, and
 *       only to the owner.
 */

const BYTES = Buffer.from("%PDF-1.7 identity card");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ storageRuntime: false });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  stores.clear();
  resetPrivateLinkKeyForTests();
});

const unique = () => Math.random().toString(36).slice(2);

async function policyId(key: string) {
  return (await prisma.uploadPolicy.findFirstOrThrow({ where: { key } })).id;
}

/** A private file as an upload door stores it: uploaded by `userId`, for an intent. */
async function aFileOf(
  userId: string | null,
  options: { policy?: string; intent?: string; isPrivate?: boolean } = {},
) {
  const storageKey = `media/${unique()}.pdf`;
  await storageForTarget("local").put({
    body: BYTES,
    key: storageKey,
    contentType: "application/pdf",
  });
  return prisma.asset.create({
    data: {
      kind: "RAW",
      storageKey,
      mimeType: "application/pdf",
      sizeBytes: BYTES.length,
      originalName: "identity-card.pdf",
      checksum: `sum-${unique()}`,
      storageTarget: "local",
      isPrivate: options.isPrivate ?? true,
      createdById: userId,
      uploadPolicyId: await policyId(options.policy ?? "ugc_attachment"),
      uploadIntent:
        options.intent ?? assetIntent(ASSET_INTENT_KIND.UgcAttachment, `entry-${unique()}`),
      variants: {},
    },
  });
}

function mint(cookie: string | undefined, id: string, variant?: string) {
  return app.inject({
    method: "POST",
    url: `/me/media/${id}/private-link`,
    ...(cookie ? { headers: { cookie } } : {}),
    payload: variant ? { variant } : {},
  });
}

async function anEntry() {
  const type = await prisma.contentType.create({
    data: { key: `job-${unique()}`, name: "Job", kind: "COLLECTION", config: {} },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A job",
      slug: `job-${unique()}`,
      status: "PUBLISHED",
      locale: "en",
      data: {},
    },
  });
}

async function aPostBy(userId: string, attachmentAssetId: string) {
  const entry = await anEntry();
  return prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId: entry.id,
      userId,
      status: "PENDING",
      bodySource: "my application",
      bodyHtml: "<p>my application</p>",
      bodyFormat: "plain",
      authorName: "Applicant",
      attachmentAssetId,
    },
  });
}

describe("POST /me/media/{id}/private-link — P1", () => {
  it("🔒 401 without a session", async () => {
    const owner = await asUser(app);
    const file = await aFileOf(owner.id);
    expect((await mint(undefined, file.id)).statusCode).toBe(401);
  });
});

describe("the uploader opens their own file — P2", () => {
  it("🔴 mints a link that serves the bytes, and audits neither end", async () => {
    const owner = await asUser(app);
    const file = await aFileOf(owner.id);
    const res = await mint(owner.cookie, file.id);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const link = res.json();
    expect(link.url).toMatch(/^\/media\/private\//);
    expect(link).toMatchObject({ variant: "original", expiresInSeconds: 120 });

    const served = await app.inject({ method: "GET", url: link.url });
    expect(served.statusCode).toBe(200);
    expect(served.rawPayload.equals(BYTES)).toBe(true);

    const audited = await prisma.auditLog.findMany({ where: { targetId: file.id } });
    expect(audited).toEqual([]);
  });

  it("an operator's link to the same file is still audited, both ends", async () => {
    const owner = await asUser(app);
    const file = await aFileOf(owner.id, { policy: "default" });
    const admin = await asAdmin(app);
    const minted = await app.inject({
      method: "POST",
      url: `/admin/media/${file.id}/private-link`,
      headers: { cookie: admin.cookie },
      payload: {},
    });
    expect(minted.statusCode, minted.body).toBe(201);
    expect((await app.inject({ method: "GET", url: minted.json().url })).statusCode).toBe(200);
    const actions = (await prisma.auditLog.findMany({ where: { targetId: file.id } }))
      .map((row) => row.action)
      .sort();
    expect(actions).toEqual(["media.private_link_downloaded", "media.private_link_minted"]);
  });
});

describe("another person's file — P3", () => {
  it("🔴 is the same 404 as a file that does not exist", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const file = await aFileOf(owner.id);
    const theirs = await mint(stranger.cookie, file.id);
    const missing = await mint(stranger.cookie, "cl_no_such_asset");
    expect(theirs.statusCode).toBe(404);
    expect(theirs.json()).toEqual(missing.json());
    expect(theirs.json().error.key).toBe("media.media_not_found");
  });

  it("🔴 a guest's upload (no uploader) is nobody's", async () => {
    const someone = await asUser(app);
    const file = await aFileOf(null);
    expect((await mint(someone.cookie, file.id)).statusCode).toBe(404);
  });
});

describe("a file attached to somebody else's record — P4", () => {
  it("🔴 another person's post makes it 404", async () => {
    const owner = await asUser(app);
    const other = await asUser(app);
    const file = await aFileOf(owner.id);
    await aPostBy(other.id, file.id);
    expect((await mint(owner.cookie, file.id)).statusCode).toBe(404);
  });

  it("🔴 an operator's record makes it 404, and a link minted before stops working", async () => {
    const owner = await asUser(app);
    const file = await aFileOf(owner.id);
    const minted = await mint(owner.cookie, file.id);
    expect(minted.statusCode).toBe(201);

    const entry = await anEntry();
    await prisma.attachment.create({
      data: {
        assetId: file.id,
        ownerType: "entry",
        ownerId: entry.id,
        group: "gallery",
        sortOrder: 0,
      },
    });
    expect((await mint(owner.cookie, file.id)).statusCode).toBe(404);
    const served = await app.inject({ method: "GET", url: minted.json().url });
    expect(served.statusCode).toBe(404);
    expect(served.json().error.key).toBe("media.private_link_invalid");
  });
});

describe("a library upload — P5", () => {
  it("🔴 a file with no upload door is the organisation's, not its uploader's", async () => {
    const operator = await asAdmin(app);
    const file = await aFileOf(operator.id, { policy: "default", intent: "" });
    expect((await mint(operator.cookie, file.id)).statusCode).toBe(404);
  });
});

describe("their own records — P6", () => {
  it("their own post leaves it theirs", async () => {
    const owner = await asUser(app);
    const file = await aFileOf(owner.id);
    await aPostBy(owner.id, file.id);
    expect((await mint(owner.cookie, file.id)).statusCode).toBe(201);
  });

  it("their own profile's avatar leaves it theirs; another's takes it away", async () => {
    const owner = await asUser(app);
    const file = await aFileOf(owner.id);
    const profile = await prisma.publicProfile.create({
      data: {
        userId: owner.id,
        handle: `h${unique()}`,
        displayName: "Owner",
        avatarAssetId: file.id,
      },
    });
    expect((await mint(owner.cookie, file.id)).statusCode).toBe(201);

    const other = await asUser(app);
    await prisma.publicProfile.create({
      data: {
        userId: other.id,
        handle: `h${unique()}`,
        displayName: "Other",
        avatarAssetId: file.id,
      },
    });
    expect((await mint(owner.cookie, file.id)).statusCode).toBe(404);
    expect(profile.avatarAssetId).toBe(file.id);
  });
});

describe("refusals, only to the owner — P7", () => {
  it("a public file is 409 to its owner and 404 to anybody else", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const file = await aFileOf(owner.id, { isPrivate: false, policy: "default" });
    const res = await mint(owner.cookie, file.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("media.private_link_public_file");
    expect((await mint(stranger.cookie, file.id)).statusCode).toBe(404);
  });

  it("a submission's file and a receipt keep their own doors (409)", async () => {
    const owner = await asUser(app);
    for (const policy of ["form_file", "payment_receipt"]) {
      const file = await aFileOf(owner.id, { policy });
      const res = await mint(owner.cookie, file.id);
      expect(res.statusCode, policy).toBe(409);
      expect(res.json().error.key).toBe("media.private_link_opened_elsewhere");
    }
  });

  it("an unknown cut is 404 to the owner, and the same 404 as any stranger's to anybody else", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const file = await aFileOf(owner.id);
    const res = await mint(owner.cookie, file.id, "thumb");
    expect(res.statusCode).toBe(404);
    expect(res.json().error.key).toBe("media.media_variant_not_found");
    expect((await mint(stranger.cookie, file.id, "thumb")).json().error.key).toBe(
      "media.media_not_found",
    );
  });
});
