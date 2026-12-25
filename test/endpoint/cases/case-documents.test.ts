import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — a customer's documents on their own case (M30 T30.24).
 *   GET|POST /me/cases/{id}/documents
 *   DELETE   /me/cases/{id}/documents/{docId}
 *   POST     /me/cases/{id}/documents/{docId}/download-token
 *   GET      /me/cases/{id}/documents/{docId}/download
 *
 * These are identity documents — a passport scan, a birth certificate — so the
 * access boundary IS the feature and almost every scenario is a refusal.
 *
 * The flow-level coverage is `test/integration/case-documents.test.ts`,
 * referenced from the scenario documents rather than repeated.
 */

/**
 * An in-memory S3 whose store this file can see, which is the point: two of
 * these scenarios are about whether an object still EXISTS after a delete, and
 * that cannot be asked of a mock that keeps its map to itself.
 */
const objects = vi.hoisted(() => new Map<string, { body: Buffer; contentType?: string }>());
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        objects.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = objects.get(key);
        if (!object) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
      }
      if (command.__type === "delete") {
        objects.delete(key);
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

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectUnnamedMediaDeletion } = await import("../../helpers/assets.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectPersisted, expectGone } = await import("../../helpers/round-trip.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("a passport scan")]);
/** A Windows executable's magic bytes, whatever the name and the declared type say. */
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(64, 0x90)]);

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

async function caseFor(userId: string) {
  const type = await prisma.contentType.create({
    data: {
      key: `program-${unique()}`,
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
      trackingCode: `CASE-${unique()}`,
      data: {},
    },
  });
}

const upload = (
  cookie: string | undefined,
  caseId: string,
  file: ReturnType<typeof multipart>,
  type = "identity",
) =>
  app.inject({
    method: "POST",
    url: `/me/cases/${caseId}/documents?type=${type}`,
    headers: { ...(cookie ? { cookie } : {}), ...file.headers },
    payload: file.payload,
  });

const listDocs = (cookie: string | undefined, caseId: string) =>
  app.inject({
    method: "GET",
    url: `/me/cases/${caseId}/documents`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const mint = (cookie: string | undefined, caseId: string, docId: string, ip = "10.20.0.1") =>
  app.inject({
    method: "POST",
    url: `/me/cases/${caseId}/documents/${docId}/download-token`,
    remoteAddress: ip,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const download = (
  cookie: string | undefined,
  caseId: string,
  docId: string,
  token?: string,
  ip = "10.20.0.1",
) =>
  app.inject({
    method: "GET",
    url: `/me/cases/${caseId}/documents/${docId}/download${token ? `?token=${token}` : ""}`,
    remoteAddress: ip,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const remove = (cookie: string | undefined, caseId: string, docId: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/cases/${caseId}/documents/${docId}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

/** An uploaded, pending identity document on the owner's own case. */
async function uploaded(cookie: string, caseId: string) {
  const res = await upload(cookie, caseId, multipart("passport.pdf", "application/pdf", PDF));
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  const doc = res.json() as { id: string; type: string; status: string };
  const row = await prisma.caseDocument.findUniqueOrThrow({ where: { id: doc.id } });
  const asset = await prisma.asset.findUniqueOrThrow({ where: { id: row.assetId } });
  return { doc, row, asset };
}

const DOC_KEYS = ["createdAt", "id", "reviewedAt", "reviewerNote", "status", "type"];

describe("POST /me/cases/{id}/documents — upload one", () => {
  it("S1 201 round-trip — the row, the asset and the stored object all exist", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);

    const { doc, row, asset } = await uploaded(user.cookie, kase.id);

    expect(doc.status).toBe("pending");
    await expectPersisted(
      "caseDocument",
      { id: doc.id },
      { userId: user.id, caseId: kase.id, type: "identity", status: "pending" },
    );
    expect(objects.has(asset.storageKey), "the bytes reached storage").toBe(true);
    expect(row.assetId).toBe(asset.id);
  });

  it("S2 422 🔴 — a renamed executable is refused on its CONTENT, and leaves no asset (AC1)", async () => {
    // Declared `application/pdf`, named `.pdf`, and its first two bytes are
    // `MZ`. An allowlist that trusted either the extension or the declared type
    // would accept this, and a case file would be a way to store an executable
    // where an officer will later download it.
    const user = await asUser(app);
    const kase = await caseFor(user.id);

    const res = await upload(
      user.cookie,
      kase.id,
      multipart("passport.pdf", "application/pdf", EXE),
    );

    expect(res.statusCode).toBe(422);
    // The second half of AC 1: no `Asset` row SURVIVES the attempt. A refusal
    // that had already written one leaves a row nothing references and bytes
    // nothing will ever sweep.
    expect(await prisma.asset.count()).toBe(0);
    expect(await prisma.caseDocument.count()).toBe(0);
    expect(objects.size, "and nothing was written to storage").toBe(0);
  });

  it("S3 422 — a DIFFERENT input: an honestly-declared type that is not allowed", async () => {
    // A real PNG, declared as a PNG. The case-document policy allows documents
    // only — `allowedKinds: ["RAW"]` — so an honest file of the wrong kind is
    // refused by the SAME check that catches the disguised one above. Without
    // this row, S2 would pass for an allowlist that refused everything.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32, 0),
    ]);

    const res = await upload(user.cookie, kase.id, multipart("scan.png", "image/png", png));

    expect(res.statusCode).toBe(422);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("S3b 201 — and a PDF still goes through, so the refusals above are the ALLOWLIST", async () => {
    // The partner assertion the lane contract asks for: a guard that refuses
    // everything is a broken product, not a security feature.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const res = await upload(user.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF));
    expect(res.statusCode).toBe(201);
  });

  it("S4 400 — a request with no file part at all", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);

    const boundary = "----boundary" + unique();
    const res = await app.inject({
      method: "POST",
      url: `/me/cases/${kase.id}/documents?type=identity`,
      headers: { cookie: user.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(`--${boundary}--\r\n`),
    });

    expectError(res, 400);
  });

  it("S5 404 🔴 — a stranger cannot upload into somebody else's case", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const kase = await caseFor(owner.id);

    expectError(
      await upload(stranger.cookie, kase.id, multipart("x.pdf", "application/pdf", PDF)),
      404,
    );
    expect(await prisma.caseDocument.count({ where: { caseId: kase.id } })).toBe(0);
  });

  it("S6 401 — no credentials", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    expectError(await upload(undefined, kase.id, multipart("x.pdf", "application/pdf", PDF)), 401);
  });

  it("S7 201 🔴 — the answer names no storage key, asset or URL (AC4)", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const res = await upload(user.cookie, kase.id, multipart("p.pdf", "application/pdf", PDF));

    const asset = await prisma.asset.findFirstOrThrow();
    expect(Object.keys(res.json()).sort()).toEqual(DOC_KEYS);
    expect(res.body).not.toContain(asset.storageKey);
    expect(res.body).not.toContain(asset.id);
    expect(res.body).not.toMatch(/https?:\/\//);
    expectNoPii(res.json());
  });
});

describe("GET /me/cases/{id}/documents — the case's documents and its checklist", () => {
  it("S1 200 — the checklist reports `missing` before the upload and the status after", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);

    const before = (await listDocs(user.cookie, kase.id)).json();
    expect(before.documents).toEqual([]);
    expect(before.checklist).toEqual([
      { key: "identity", label: "ID", required: true, status: "missing" },
    ]);

    await uploaded(user.cookie, kase.id);

    const after = (await listDocs(user.cookie, kase.id)).json();
    expect(after.documents).toHaveLength(1);
    expect(after.checklist[0].status).toBe("pending");
  });

  it("S2 200 🔴 — no storage key, asset id or URL anywhere in the listing (AC4)", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { asset } = await uploaded(user.cookie, kase.id);

    const res = await listDocs(user.cookie, kase.id);
    expect(Object.keys(res.json().documents[0]).sort()).toEqual(DOC_KEYS);
    expect(res.body).not.toContain(asset.storageKey);
    expect(res.body).not.toContain(asset.id);
    expect(res.body).not.toMatch(/https?:\/\//);
  });

  it("S3 404 — a DIFFERENT input: a stranger's case id", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const kase = await caseFor(owner.id);
    await uploaded(owner.cookie, kase.id);

    expectError(await listDocs(stranger.cookie, kase.id), 404);
  });

  it("S4 401 — no credentials", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    expectError(await listDocs(undefined, kase.id), 401);
  });

  it("S5 200 — a case's documents are never cached", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    expect((await listDocs(user.cookie, kase.id)).headers["cache-control"]).toBe(
      "private, no-store",
    );
  });
});

describe("POST /me/cases/{id}/documents/{docId}/download-token — mint one", () => {
  it("S1 201 — a short-lived grant, and only its hash is stored (AC4)", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);

    const res = await mint(user.cookie, kase.id, doc.id);

    expect(res.statusCode).toBe(201);
    expect(Object.keys(res.json()).sort()).toEqual(["expiresInSeconds", "token"]);
    expect(res.json().expiresInSeconds).toBe(120);
    // A leaked token row must not be a download. The raw token exists only in
    // this response.
    const grant = await prisma.caseDownloadToken.findFirstOrThrow();
    expect(grant.tokenHash).not.toBe(res.json().token);
    expect(res.body).not.toMatch(/https?:\/\//);
  });

  it("S5 201 round-trip — the grant row records the document, the address and the expiry", async () => {
    // Everything the redemption will check, written at mint time. A grant that
    // stored no address would silently drop the network binding, and a grant
    // whose expiry was wrong would either die immediately or outlive its two
    // minutes — neither visible in the response, which says only "120".
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);

    const res = await mint(user.cookie, kase.id, doc.id, "10.20.0.7");

    const grant = await prisma.caseDownloadToken.findFirstOrThrow();
    expect(grant.documentId).toBe(doc.id);
    expect(grant.requestIp).toBe("10.20.0.7");
    expect(grant.usedAt).toBeNull();
    const ttlMs = grant.expiresAt.getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(60_000);
    expect(ttlMs).toBeLessThanOrEqual(res.json().expiresInSeconds * 1000 + 2000);
  });

  it("S2 404 🔴 — a stranger cannot mint a token for somebody else's document", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const kase = await caseFor(owner.id);
    const { doc } = await uploaded(owner.cookie, kase.id);

    expectError(await mint(stranger.cookie, kase.id, doc.id), 404);
    expect(await prisma.caseDownloadToken.count()).toBe(0);
  });

  it("S3 404 — a document id nobody has", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    expectError(await mint(user.cookie, kase.id, "not-a-real-id"), 404);
  });

  it("S4 401 — no credentials", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    expectError(await mint(undefined, kase.id, doc.id), 401);
  });
});

describe("GET /me/cases/{id}/documents/{docId}/download — redeem it", () => {
  it("S1 200 round-trip 🔴 — the bytes, the forced-attachment headers, and the token spent", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    const token = (await mint(user.cookie, kase.id, doc.id)).json().token;

    const res = await download(user.cookie, kase.id, doc.id, token);

    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(PDF)).toBe(true);
    // An identity document rendered inline in the site's origin, or sniffed by
    // the extension, is the failure these four headers exist for.
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["content-security-policy"]).toContain("sandbox");
    const grant = await prisma.caseDownloadToken.findFirstOrThrow();
    expect(grant.usedAt, "single-use: spent on the first success").not.toBeNull();
  });

  it("S2 410 🔴 — the same token a second time (AC2)", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    const token = (await mint(user.cookie, kase.id, doc.id)).json().token;

    expect((await download(user.cookie, kase.id, doc.id, token)).statusCode).toBe(200);
    expectError(await download(user.cookie, kase.id, doc.id, token), 410);
  });

  it("S3 403 🔴 — an expired token (AC2)", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    const token = (await mint(user.cookie, kase.id, doc.id)).json().token;
    await prisma.caseDownloadToken.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expectError(await download(user.cookie, kase.id, doc.id, token), 403);
  });

  it("S4 403 🔴 — a token redeemed from another address (AC2)", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    const token = (await mint(user.cookie, kase.id, doc.id, "10.20.0.1")).json().token;

    expectError(await download(user.cookie, kase.id, doc.id, token, "10.99.9.9"), 403);
    expect(
      (await prisma.caseDownloadToken.findFirstOrThrow()).usedAt,
      "and a refused redemption does not spend it",
    ).toBeNull();
  });

  it("S5 400 — no token, then 403 for one nobody minted", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);

    expectError(await download(user.cookie, kase.id, doc.id), 400);
    expectError(await download(user.cookie, kase.id, doc.id, "not-a-real-token"), 403);
  });

  it("S7 404 — a token is the caller's, or it is nobody's (#894)", async () => {
    // AC 2 asks that "use by another user" fail. It did not: redemption checked
    // the token, its expiry, its single use and the minting ADDRESS, and never
    // the caller. A second signed-in account on the same address that held the
    // token downloaded the document — and "same address" is a household, an
    // office, a school or a mobile carrier's NAT, while the raw token travels in
    // a QUERY STRING and so reaches access logs, proxy logs and browser history.
    const owner = await asUser(app);
    const other = await asUser(app);
    const kase = await caseFor(owner.id);
    const { doc } = await uploaded(owner.cookie, kase.id);
    const token = (await mint(owner.cookie, kase.id, doc.id, "10.20.0.1")).json().token;

    // Same address, same token, different account.
    const res = await download(other.cookie, kase.id, doc.id, token, "10.20.0.1");
    expectError(res, 404);
    expect(res.rawPayload.equals(PDF), "no bytes reached the other account").toBe(false);

    // 🔴 404, not 403, and the same 404 an unknown document id gives — so a
    // token cannot become an oracle for which document ids exist.
    const unknown = await download(
      other.cookie,
      kase.id,
      `cm${"z".repeat(23)}`,
      token,
      "10.20.0.1",
    );
    expect(unknown.statusCode, "the same answer for a document that is not there").toBe(404);
    expect(res.json().error.code).toBe(unknown.json().error.code);

    // And the refusal did NOT spend the token: the owner can still use it.
    const ok = await download(owner.cookie, kase.id, doc.id, token, "10.20.0.1");
    expect(ok.statusCode, ok.body.slice(0, 160)).toBe(200);
    expect(ok.rawPayload.equals(PDF)).toBe(true);
  });

  it("S7b 404 — access is re-checked when the token is SPENT, not when it was minted (#894)", async () => {
    // The minter check alone passes this: the same person mints and redeems.
    // What changed in the two minutes the token lives is whether they may still
    // see the document — which is why redemption runs `accessibleDocument`, the
    // same check the mint runs, rather than trusting a decision from before.
    //
    // 🔴 The discriminating fixture is the OWNER changing, not the case: a case
    // mismatch is caught by a separate branch that exists either way, so a
    // scenario built on it cannot tell the access re-check from that branch. A
    // sabotage reverting the redemption to a raw document read reddened nothing
    // until this was written that way.
    const owner = await asUser(app);
    const someoneElse = await asUser(app);
    const kase = await caseFor(owner.id);
    const { doc } = await uploaded(owner.cookie, kase.id);
    const token = (await mint(owner.cookie, kase.id, doc.id)).json().token;

    // The document is reassigned — a merge, a correction, a support action.
    await prisma.caseDocument.update({
      where: { id: doc.id },
      data: { userId: someoneElse.id },
    });

    const res = await download(owner.cookie, kase.id, doc.id, token);
    expectError(res, 404);
    expect(res.rawPayload.equals(PDF), "no bytes were served").toBe(false);
  });

  it("S7c the audit row for a download names who took the bytes (#894)", async () => {
    // It named nobody: `recordAudit` was called with no `actorId`. An identity
    // document downloaded by nobody in particular is an audit trail that cannot
    // answer the one question it exists for.
    const owner = await asUser(app);
    const kase = await caseFor(owner.id);
    const { doc } = await uploaded(owner.cookie, kase.id);
    const token = (await mint(owner.cookie, kase.id, doc.id)).json().token;

    expect((await download(owner.cookie, kase.id, doc.id, token)).statusCode).toBe(200);

    const row = await prisma.auditLog.findFirst({
      where: { action: "case_document.downloaded", targetId: doc.id },
      orderBy: { createdAt: "desc" },
    });
    expect(row?.actorId, "the download's audit row must name an actor").toBe(owner.id);

    // And the token row records who spent it, which is what makes the two
    // agree if the audit row is ever rotated away.
    const grant = await prisma.caseDownloadToken.findFirst({
      where: { documentId: doc.id },
      orderBy: { createdAt: "desc" },
    });
    expect(grant?.mintedById).toBe(owner.id);
    expect(grant?.usedById).toBe(owner.id);
  });

  it("S6 401 — no credentials, even holding a valid token", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    const token = (await mint(user.cookie, kase.id, doc.id)).json().token;

    expectError(await download(undefined, kase.id, doc.id, token), 401);
  });
});

describe("DELETE /me/cases/{id}/documents/{docId} — remove one", () => {
  it("S1 204 round-trip — the document leaves the listing and its asset row goes", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc, asset } = await uploaded(user.cookie, kase.id);

    expect((await remove(user.cookie, kase.id, doc.id)).statusCode).toBe(204);

    await expectGone("caseDocument", { id: doc.id });
    await expectGone("asset", { id: asset.id });
    expect((await listDocs(user.cookie, kase.id)).json().documents).toEqual([]);
  });

  it("S2 204 🔴 — an outstanding token dies with the document (AC3)", async () => {
    // The token row cascades on the document, so a link minted a minute ago
    // stops working the moment the document is deleted. That is enforced by the
    // RELATION and nothing in the delete path mentions tokens — which is why it
    // is asserted here rather than assumed.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    const token = (await mint(user.cookie, kase.id, doc.id)).json().token;

    await remove(user.cookie, kase.id, doc.id);

    expect(await prisma.caseDownloadToken.count()).toBe(0);
    const res = await download(user.cookie, kase.id, doc.id, token);
    expect(res.statusCode, "the outstanding link is dead").toBeGreaterThanOrEqual(400);
  });

  it("S3 403 🔴 — a document an admin has already reviewed cannot be deleted (AC3)", async () => {
    // The documented rule: only a PENDING document may be withdrawn. Otherwise
    // a case could be assembled, approved, and then emptied of the evidence it
    // was approved on.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc, asset } = await uploaded(user.cookie, kase.id);
    await prisma.caseDocument.update({
      where: { id: doc.id },
      data: { status: "approved", reviewedAt: new Date() },
    });

    expectError(await remove(user.cookie, kase.id, doc.id), 403);

    // It does not vanish silently: the row, the asset and the bytes all stay.
    await expectPersisted("caseDocument", { id: doc.id }, { status: "approved" });
    await expectPersisted("asset", { id: asset.id }, {});
    expect(objects.has(asset.storageKey)).toBe(true);
  });

  it("S1b 204 — the bytes go with the row (#893)", async () => {
    // This scenario used to record the opposite — "MEASURED: the stored OBJECT
    // outlives the delete" — pinned as it was so the fix would turn it red.
    // `deleteCaseDocumentForUser` called `deleteAsset`, which is
    // `prisma.asset.delete`: the ROW. The file is a passport scan or a birth
    // certificate, and nothing removed it.
    //
    // It now goes through `deleteMedia`, which resolves the bucket from the
    // ASSET's own target rather than from the policy's — a policy repointed
    // after the upload would otherwise send the delete to a bucket that never
    // held the object, find nothing, and succeed.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc, asset } = await uploaded(user.cookie, kase.id);
    expect(objects.has(asset.storageKey)).toBe(true);

    expect((await remove(user.cookie, kase.id, doc.id)).statusCode).toBe(204);

    await expectGone("asset", { id: asset.id });
    await expectGone("caseDocument", { id: doc.id });
    expect(objects.has(asset.storageKey), "the identity document is still in storage").toBe(false);
    // …and its name does not stay in the audit log either: the customer took
    // their own file back, so the media layer's entry describes it and does
    // not name it.
    await expectUnnamedMediaDeletion(asset.id, "owner", {
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
    });
  });

  it("S1c 204 — bytes another asset shares are NOT taken with it (#893)", async () => {
    // The half a plain `storage.delete` would have got wrong. Every variant key
    // is derived from the checksum, so two assets can point at one object — and
    // deleting this document's bytes would strip the other one's file. The
    // upload dedupe makes it rare, and "rare" is not a property to delete
    // somebody's files on, which is why `deleteMedia` checks rather than
    // assumes.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc, asset } = await uploaded(user.cookie, kase.id);

    // A second asset row over the same bytes and the same checksum.
    const twin = await prisma.asset.create({
      data: {
        storageKey: asset.storageKey,
        checksum: asset.checksum,
        originalName: "twin.pdf",
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        kind: asset.kind,
        storageTarget: asset.storageTarget,
      },
    });

    expect((await remove(user.cookie, kase.id, doc.id)).statusCode).toBe(204);

    await expectGone("asset", { id: asset.id });
    await expectPersisted("asset", { id: twin.id }, {});
    expect(objects.has(asset.storageKey), "the twin's bytes were taken with it").toBe(true);
  });

  it("S1d 204 — a file another record still needs is KEPT, and the delete still succeeds", async () => {
    // 🔴 The refusal #893 brought along with the repair. `deleteMedia` throws
    // `ConflictError` when something else references the asset — right for the
    // media library, wrong here in both directions: the `CaseDocument` row is
    // already deleted by that line, so a 409 would leave the document gone, the
    // bytes kept, and the customer told their own passport scan is "in use"
    // about something they cannot act on. It would also be a status this route
    // does not declare, which is how the thrown-status registry found it.
    //
    // Reaching it means another record genuinely needs the bytes, so keeping
    // them is correct — and #893 exists because a deletion that quietly kept an
    // identity document looked like success, so the audit entry says so.
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc, asset } = await uploaded(user.cookie, kase.id);
    // A second record pointing at the SAME asset row, which is what makes the
    // usage count non-zero after the document row is gone.
    await prisma.attachment.create({
      data: {
        assetId: asset.id,
        ownerType: "entry",
        ownerId: `owner-${Math.random().toString(36).slice(2, 10)}`,
        group: "gallery",
        sortOrder: 0,
      },
    });

    expect((await remove(user.cookie, kase.id, doc.id)).statusCode).toBe(204);

    await expectGone("caseDocument", { id: doc.id });
    await expectPersisted("asset", { id: asset.id }, {});
    expect(objects.has(asset.storageKey), "the other record's file was taken").toBe(true);
    const [row] = await prisma.auditLog.findMany({ where: { action: "case_document.deleted" } });
    expect(row?.metadata).toMatchObject({ assetRetained: true });
  });

  it("S4 404 🔴 — a stranger's document id, with their row untouched", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const kase = await caseFor(owner.id);
    const { doc } = await uploaded(owner.cookie, kase.id);
    const before = await prisma.caseDocument.findUniqueOrThrow({ where: { id: doc.id } });

    expectError(await remove(stranger.cookie, kase.id, doc.id), 404);

    expect(await prisma.caseDocument.findUniqueOrThrow({ where: { id: doc.id } })).toEqual(before);
  });

  it("S5 404 — a DIFFERENT input: a document id that belongs to another case", async () => {
    const user = await asUser(app);
    const one = await caseFor(user.id);
    const other = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, one.id);

    // The document is the caller's, but not this case's — the pair has to match.
    expectError(await remove(user.cookie, other.id, doc.id), 404);
  });

  it("S6 401 — no credentials", async () => {
    const user = await asUser(app);
    const kase = await caseFor(user.id);
    const { doc } = await uploaded(user.cookie, kase.id);
    expectError(await remove(undefined, kase.id, doc.id), 401);
  });
});
