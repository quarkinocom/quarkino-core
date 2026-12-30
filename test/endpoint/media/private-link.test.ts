import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import { memoryStorage } from "../../helpers/storage.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

/** One in-memory store per location, so the bytes a link serves are the ones written. */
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
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { storageForTarget } = await import("../../../src/lib/storage/s3-storage.js");
const { redactUrl } = await import("../../../src/config/log-redact.js");
const { resetPrivateLinkKeyForTests } =
  await import("../../../src/services/media/private-link.service.js");

/**
 * Signed links to private files (#158 E, ADR D-010).
 *
 *   L1. 🔴 a link is minted only for a file the operator may open: the link
 *       capability alone opens nothing, the file's own content decides, and
 *       another organisation's file is the same 404 as a missing one.
 *   L2. a case document and a public file are refused; an unknown cut is 404.
 *   L3. the link serves the bytes, uncached, with no referrer, audited in the
 *       minter's name.
 *   L4. 🔴 a link opens only what it names, only until it ends, and only as
 *       signed; every failure is one 404.
 *   L5. a file made public, or quarantined, after the link was made is refused.
 *   L6. 🔴 a private file is unreachable through the public route and its
 *       variants, and the token never reaches a log line.
 *   L7. the lifetime setting is held to a few minutes.
 */

const BYTES = Buffer.from("%PDF-1.7 private");
const THUMB = Buffer.from("thumbnail-bytes");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  stores.clear();
  resetPrivateLinkKeyForTests();
});

async function policyId(key: string) {
  return (await prisma.uploadPolicy.findFirstOrThrow({ where: { key } })).id;
}

async function aPrivateFile(
  options: {
    policy?: string;
    organizationId?: string;
    isPrivate?: boolean;
    uploadIntent?: string;
  } = {},
) {
  const storageKey = `media/${Math.random().toString(36).slice(2)}.pdf`;
  const thumbKey = `${storageKey}.thumb.webp`;
  const storage = storageForTarget("local");
  await storage.put({ body: BYTES, key: storageKey, contentType: "application/pdf" });
  await storage.put({ body: THUMB, key: thumbKey, contentType: "image/webp" });
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey,
      mimeType: "image/png",
      sizeBytes: BYTES.length,
      originalName: "proof.png",
      checksum: `sum-${Math.random()}`,
      storageTarget: "local",
      isPrivate: options.isPrivate ?? true,
      uploadPolicyId: await policyId(options.policy ?? "default"),
      variants: { thumb: { key: thumbKey, width: 10, height: 10, format: "webp" } },
      ...(options.uploadIntent ? { uploadIntent: options.uploadIntent } : {}),
      ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    },
  });
}

function mint(cookie: string, id: string, variant?: string, headers: object = {}) {
  return app.inject({
    method: "POST",
    url: `/admin/media/${id}/private-link`,
    headers: { cookie, ...headers },
    payload: variant ? { variant } : {},
  });
}

async function linkFor(id: string, variant?: string): Promise<string> {
  const admin = await asAdmin(app);
  const res = await mint(admin.cookie, id, variant);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().url as string;
}

describe("POST /admin/media/{id}/private-link — L1, only for a file the operator may open", () => {
  it("🔒 401 without a session, 403 without the link capability", async () => {
    const asset = await aPrivateFile();
    expect(
      (await app.inject({ method: "POST", url: `/admin/media/${asset.id}/private-link` }))
        .statusCode,
    ).toBe(401);
    const reader = await asAdminWithCapability(app, ["media:read"]);
    expect((await mint(reader.cookie, asset.id)).statusCode).toBe(403);
  });

  it("🔴 the link capability alone opens nothing: the library file asks for media.view", async () => {
    const asset = await aPrivateFile();
    const linkOnly = await asAdminWithCapability(app, ["media:private_link"]);
    const refused = await mint(linkOnly.cookie, asset.id);
    expect(refused.statusCode).toBe(404);
    expect(refused.json().error.key).toBe("media.media_not_found");

    const reader = await asAdminWithCapability(app, ["media:private_link", "media:read"]);
    expect((await mint(reader.cookie, asset.id)).statusCode).toBe(201);
  });

  it.each([
    ["PENDING", "media.private_link_being_checked"],
    ["INFECTED", "media.private_link_withheld"],
    ["FAILED", "media.private_link_withheld"],
  ] as const)(
    "🔴 a file whose check is %s gets no link, and is told why (#341)",
    async (scanStatus, key) => {
      const asset = await aPrivateFile();
      await prisma.asset.update({ where: { id: asset.id }, data: { scanStatus } });
      const admin = await asAdmin(app);
      const res = await mint(admin.cookie, asset.id);
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().error.key).toBe(key);
      // Whoever may not see the file is told nothing of its check.
      const linkOnly = await asAdminWithCapability(app, ["media:private_link"]);
      expect((await mint(linkOnly.cookie, asset.id)).statusCode).toBe(404);
    },
  );

  it("🔴 a claim's evidence asks for the claims permission, not the library's", async () => {
    const asset = await aPrivateFile({ policy: "claim_evidence" });
    const library = await asAdminWithCapability(app, ["media:private_link", "media:read"]);
    expect((await mint(library.cookie, asset.id)).statusCode).toBe(404);
    const desk = await asAdminWithCapability(app, ["media:private_link", "claims:manage"]);
    expect((await mint(desk.cookie, asset.id)).statusCode).toBe(201);
  });

  it("🔴 a submission's file and a receipt are opened from their own record", async () => {
    const admin = await asAdmin(app);
    for (const policy of ["form_file", "payment_receipt"]) {
      const asset = await aPrivateFile({ policy });
      const res = await mint(admin.cookie, asset.id);
      expect(res.statusCode, policy).toBe(409);
      expect(res.json().error.key).toBe("media.private_link_opened_elsewhere");
    }
  });

  it("🔴 another organisation's file is the same 404 as a missing one", async () => {
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const operator = await asOperatorIn(app, company, ["media:private_link", "media:read"]);
    const theirs = await aPrivateFile({ organizationId: company.id });
    const ours = await aPrivateFile();

    const foreign = await mint(operator.cookie, ours.id, undefined, operator.headers);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json().error.key).toBe("media.media_not_found");
    const missing = await mint(operator.cookie, "no-such-asset", undefined, operator.headers);
    expect(missing.json()).toEqual(foreign.json());

    expect((await mint(operator.cookie, theirs.id, undefined, operator.headers)).statusCode).toBe(
      201,
    );
  });
});

describe("POST /admin/media/{id}/private-link — L2, what is not linked", () => {
  it("refuses a case document and a public file, and answers 404 for an unknown cut", async () => {
    const admin = await asAdmin(app);
    const publicFile = await aPrivateFile({ isPrivate: false });
    const publicRes = await mint(admin.cookie, publicFile.id);
    expect(publicRes.statusCode).toBe(409);
    expect(publicRes.json().error.key).toBe("media.private_link_public_file");

    const asset = await aPrivateFile();
    const variant = await mint(admin.cookie, asset.id, "nope");
    expect(variant.statusCode).toBe(404);
    expect(variant.json().error.key).toBe("media.media_variant_not_found");

    const user = await prisma.user.create({ data: { email: `c${Math.random()}@example.com` } });
    await prisma.caseDocument.create({
      data: { userId: user.id, assetId: asset.id, type: "identity" },
    });
    const caseDoc = await mint(admin.cookie, asset.id);
    expect(caseDoc.statusCode).toBe(409);
    expect(caseDoc.json().error.key).toBe("media.private_link_case_document");
  });
});

describe("GET /media/private/{token} — L3, the file, uncached and on record", () => {
  it("serves the bytes with no-store and no referrer, and audits both ends", async () => {
    const admin = await asAdmin(app);
    const asset = await aPrivateFile();
    const minted = await mint(admin.cookie, asset.id);
    expect(minted.statusCode).toBe(201);
    expect(minted.headers["cache-control"]).toBe("no-store");
    const { url, expiresInSeconds } = minted.json();
    expect(url).toMatch(/^\/media\/private\//);
    expect(expiresInSeconds).toBe(120);

    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.equals(BYTES)).toBe(true);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers.etag).toBeUndefined();

    const actions = await prisma.auditLog.findMany({
      where: { targetId: asset.id },
      orderBy: { createdAt: "asc" },
    });
    expect(actions.map((a) => [a.action, a.actorId])).toEqual([
      ["media.private_link_minted", admin.id],
      ["media.private_link_downloaded", admin.id],
    ]);
  });
});

describe("GET /media/private/{token} — L9, a download that cannot be recorded (#356)", () => {
  /** The next audit row is lost, as a database that hiccups loses it. */
  const loseTheRow = () =>
    vi.spyOn(prisma.auditLog, "create").mockRejectedValueOnce(new Error("the row is lost"));
  afterEach(() => vi.restoreAllMocks());

  it("🔴 a file a person sent is not opened: 503, none of its bytes, and it opens once recorded", async () => {
    for (const given of [{ policy: "claim_evidence" }, { uploadIntent: "ugc" }]) {
      const asset = await aPrivateFile(given);
      const url = await linkFor(asset.id);
      loseTheRow();
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json().error.key).toBe("media.private_link_not_recorded");
      expect(res.rawPayload.includes(BYTES)).toBe(false);
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(200);
    }
  });

  it("a file of the library is opened, and the lost row is logged", async () => {
    const url = await linkFor((await aPrivateFile()).id);
    loseTheRow();
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.rawPayload.equals(BYTES)).toBe(true);
  });
});

describe("GET /media/private/{token} — L10, a refusal a person reads in a browser tab", () => {
  const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
  const open = (url: string, accept: string, language = "en") =>
    app.inject({ method: "GET", url, headers: { accept, "accept-language": language } });
  const failOnce = () =>
    vi.spyOn(prisma.auditLog, "create").mockRejectedValueOnce(new Error("the row is lost"));
  afterEach(() => vi.restoreAllMocks());

  it("🔴 is a page in the reader's language, with a way to try again and nothing of the token", async () => {
    const asset = await aPrivateFile({ policy: "claim_evidence" });
    const url = await linkFor(asset.id);
    failOnce();
    const res = await open(url, BROWSER, "fa");
    expect(res.statusCode).toBe(503);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-security-policy"]).toMatch(/^default-src 'none'/);
    expect(res.headers["content-security-policy"]).not.toContain("unsafe");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.body).toContain('lang="fa" dir="rtl"');
    expect(res.body).toContain("باز شدن آن ثبت نشد");
    expect(res.body).toContain('<a href="">تلاش دوباره</a>');
    const token = url.slice("/media/private/".length);
    for (const secret of [...token.split("."), asset.id, asset.originalName, asset.storageKey]) {
      expect(res.body).not.toContain(secret);
    }
    // The same address again, which is what the link asks for.
    expect((await open(url, BROWSER)).rawPayload.equals(BYTES)).toBe(true);
  });

  it("🔴 offers no second try for a link that has ended", async () => {
    const res = await open("/media/private/not.a-token", BROWSER);
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.body).toContain("This link is not valid, or has expired.");
    expect(res.body).not.toContain("<a ");
  });

  it("is the envelope for everything else, and is not stored either", async () => {
    for (const accept of ["application/json", "*/*", "text/html;q=0, application/json"]) {
      const res = await open("/media/private/not.a-token", accept);
      expect(expectError(res, 404).key).toBe("media.private_link_invalid");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  });
});

describe("GET /media/private/{token} — L4, only what it names, only until it ends", () => {
  it("🔴 a link to the thumbnail does not open the original, nor another file", async () => {
    const asset = await aPrivateFile();
    const other = await aPrivateFile();
    const url = await linkFor(asset.id, "thumb");
    const thumb = await app.inject({ method: "GET", url });
    expect(thumb.rawPayload.equals(THUMB)).toBe(true);

    const [payload, signature] = url.slice("/media/private/".length).split(".");
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
    const forge = (change: object) =>
      `/media/private/${Buffer.from(JSON.stringify({ ...claims, ...change })).toString("base64url")}.${signature}`;

    for (const forged of [
      forge({ r: "original" }),
      forge({ a: other.id }),
      forge({ e: claims.e + 3600 }),
      `${url.slice(0, -2)}AA`,
      url.replace(".", ""),
      "/media/private/x.y.z",
    ]) {
      const res = await app.inject({ method: "GET", url: forged });
      expect(res.statusCode, forged).toBe(404);
      expect(res.json().error.key).toBe("media.private_link_invalid");
    }
  });

  it("🔴 an expired link is refused", async () => {
    const asset = await aPrivateFile();
    const url = await linkFor(asset.id);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 121_000 });
    try {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.key).toBe("media.private_link_invalid");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("GET /media/private/{token} — L5, the file is read again", () => {
  it("refuses a file made public, or quarantined, since the link was made", async () => {
    const asset = await aPrivateFile();
    const url = await linkFor(asset.id);
    await prisma.asset.update({ where: { id: asset.id }, data: { scanStatus: "INFECTED" } });
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);

    const second = await aPrivateFile();
    const secondUrl = await linkFor(second.id);
    await prisma.asset.update({ where: { id: second.id }, data: { isPrivate: false } });
    expect((await app.inject({ method: "GET", url: secondUrl })).statusCode).toBe(404);
  });
});

describe("GET /media/{assetId} — L6, a private file is never on the public route", () => {
  it("🔴 404 on the asset, the original, every variant and its key; the token is not logged", async () => {
    const asset = await aPrivateFile();
    for (const url of [
      `/media/${asset.id}`,
      `/media/${asset.id}/original`,
      `/media/${asset.id}/thumb`,
      `/media/${asset.storageKey}`,
      `/media/${encodeURIComponent(asset.storageKey)}`,
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
      expect(res.rawPayload.includes(BYTES)).toBe(false);
    }
    const url = await linkFor(asset.id);
    expect(redactUrl(url)).toBe("/media/private/[redacted]");
  });
});

describe("POST /admin/media/{id}/private-link — L7, the lifetime is a few minutes", () => {
  it("holds the setting between 30 and 600 seconds", async () => {
    const admin = await asAdmin(app);
    const asset = await aPrivateFile();
    for (const [stored, expected] of [
      [5, 30],
      [300, 300],
      [99_999, 600],
    ] as const) {
      await prisma.setting.upsert({
        where: { key: "media_private_link_ttl_seconds" },
        create: {
          key: "media_private_link_ttl_seconds",
          type: "NUMBER",
          value: stored,
          group: "media",
          label: "Private link lifetime",
        },
        update: { value: stored },
      });
      const res = await mint(admin.cookie, asset.id);
      expect(res.json().expiresInSeconds, String(stored)).toBe(expected);
    }
  });

  it("🔴 a link lives as long as the setting says, not the default (#178)", async () => {
    const admin = await asAdmin(app);
    const asset = await aPrivateFile();
    await prisma.setting.upsert({
      where: { key: "media_private_link_ttl_seconds" },
      create: {
        key: "media_private_link_ttl_seconds",
        type: "NUMBER",
        value: 300,
        group: "media",
        label: "Private link lifetime",
      },
      update: { value: 300 },
    });
    const minted = await mint(admin.cookie, asset.id);
    expect(minted.statusCode, minted.body).toBe(201);
    const { url } = minted.json() as { url: string };
    const start = Date.now();
    try {
      // Past the default lifetime of 120 s, inside the 300 the setting gives.
      vi.useFakeTimers({ toFake: ["Date"], now: start + 200_000 });
      const open = await app.inject({ method: "GET", url });
      expect(open.statusCode).toBe(200);
      expect(open.rawPayload.equals(BYTES)).toBe(true);
      vi.setSystemTime(start + 301_000);
      const late = await app.inject({ method: "GET", url });
      expect(late.statusCode).toBe(404);
      expect(late.json().error.key).toBe("media.private_link_invalid");
    } finally {
      vi.useRealTimers();
    }
  });
});
