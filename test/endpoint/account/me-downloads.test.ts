import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";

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
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

/**
 * Endpoint QA for the buyer's library (M30 T30.171 / issue #791).
 *
 * 🔴 The criteria were already covered. `test/integration/downloads-library.test.ts`
 * is 539 lines written against these same eight acceptance criteria and proves
 * every one of them through a real checkout — see the audit table in
 * `docs/endpoints/scenarios/profile/GET_me_downloads.md`.
 *
 * This file is deliberately NOT a second copy of that. It seeds grants directly
 * and works the status-class matrix the flow file has no reason to touch:
 * pagination bounds, the empty set, both unauthenticated shapes, the leak
 * surface over the raw body, and the rows a checkout cannot produce — a
 * vanished asset, a lead grant, a guest's order. Plus one extension: the 404
 * identity across all FOUR reasons an entitlement can be invisible, not two.
 */

let app: FastifyInstance;
let seq = 0;
const unique = () => `${(seq += 1)}-${Math.random().toString(36).slice(2, 8)}`;

/** A published entry whose album carries one asset. */
async function product(fileName: string | null = "guide.pdf") {
  const tag = unique();
  const type =
    (await prisma.contentType.findUnique({ where: { key: "product" } })) ??
    (await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    }));
  const asset = fileName
    ? await prisma.asset.create({
        data: {
          kind: "RAW",
          storageKey: `bucket/secret-key-${tag}`,
          checksum: `c-${tag}`,
          mimeType: "application/pdf",
          sizeBytes: 10,
          originalName: fileName,
        },
      })
    : null;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: `Item ${tag}`,
      slug: `item-${tag}`,
      status: "PUBLISHED",
      locale: "en",
      data: { product_files: [{ assetId: asset?.id ?? `gone-${tag}` }] },
    },
  });
  return { entry, asset };
}

/** A paid order for this account, seeded directly — no checkout needed here. */
async function order(userId: string | null, over: { refundedCents?: number } = {}) {
  const tag = unique();
  return prisma.order.create({
    data: {
      orderNumber: `QC-2026-${tag}`,
      email: `buyer-${tag}@example.com`,
      userId,
      stateKey: "paid",
      paymentStatus: "PAID",
      subtotalCents: 100000,
      totalCents: 100000,
      netCents: 100000,
      vatCents: 0,
      ...(over.refundedCents ? { refundedCents: over.refundedCents } : {}),
    },
  });
}

/** One entitlement: the grant a paid line earned. */
async function grant(
  entryId: string,
  orderId: string | null,
  over: {
    maxUses?: number;
    usedCount?: number;
    usedAt?: Date | null;
    expiresAt?: Date;
    revokedAt?: Date;
    email?: string;
  } = {},
) {
  const tag = unique();
  return prisma.downloadGrant.create({
    data: {
      entryId,
      fieldKey: "product_files",
      itemIndex: 0,
      email: over.email ?? `snapshot-${tag}@example.com`,
      tokenHash: createHash("sha256").update(`token-${tag}`).digest("hex"),
      expiresAt: over.expiresAt ?? new Date(Date.now() + 3_600_000),
      maxUses: over.maxUses ?? 3,
      usedCount: over.usedCount ?? 0,
      requestIp: "203.0.113.9",
      ...(over.usedAt !== undefined ? { usedAt: over.usedAt } : {}),
      ...(over.revokedAt ? { revokedAt: over.revokedAt, revokeReason: "refunded" } : {}),
      ...(orderId ? { orderId } : {}),
    },
  });
}

/** A buyer with one live entitlement — the ordinary fixture. */
async function boughtBy(userId: string | null, over = {}) {
  const { entry, asset } = await product();
  const row = await order(userId);
  return { grant: await grant(entry.id, row.id, over), order: row, entry, asset };
}

const library = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/downloads${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const mint = (id: string, cookie?: string) =>
  app.inject({
    method: "POST",
    url: `/me/downloads/${id}/link`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("GET /me/downloads — one row per purchased file per order, and three ways to be absent", () => {
  it("S1 200 — the rows carry their order, their allowance and their file", async () => {
    const buyer = await asUser(app);
    const older = await boughtBy(buyer.id, { maxUses: 5, usedCount: 2 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await boughtBy(buyer.id);

    const res = await library(buyer.cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(
      body.downloads.map((d: { id: string }) => d.id),
      "newest purchase first",
    ).toEqual([newer.grant.id, older.grant.id]);
    expect(body.downloads[1]).toMatchObject({
      orderId: older.order.id,
      orderNumber: older.order.orderNumber,
      fileName: "guide.pdf",
      maxUses: 5,
      usedCount: 2,
      remainingUses: 3,
      expired: false,
    });
  });

  it("S2 200 — a DIFFERENT input: the page moves and the total describes the whole set", async () => {
    const buyer = await asUser(app);
    await boughtBy(buyer.id);
    await boughtBy(buyer.id);
    await boughtBy(buyer.id);

    const first = (await library(buyer.cookie, "?pageSize=1&page=1")).json();
    const second = (await library(buyer.cookie, "?pageSize=1&page=2")).json();
    expect(first.downloads).toHaveLength(1);
    expect(second.downloads).toHaveLength(1);
    expect(first.downloads[0].id, "two different rows").not.toBe(second.downloads[0].id);
    expect(
      [first.total, second.total],
      "the count describes the set, never the page's own length",
    ).toEqual([3, 3]);
  });

  it("S3 200 🔴 — another buyer's purchases are not in this library", async () => {
    const buyer = await asUser(app);
    const other = await asUser(app);
    await boughtBy(buyer.id);
    const theirs = await boughtBy(other.id);

    const res = await library(buyer.cookie);
    expect(res.json().total).toBe(1);
    expect(res.body, "their entitlement id reached somebody else's library").not.toContain(
      theirs.grant.id,
    );
    expect(res.body).not.toContain(theirs.order.orderNumber);
  });

  it("S4 200 🔴 — a guest's order reaches no library, whatever address it was placed under (AC7)", async () => {
    const buyer = await asUser(app);
    const { entry } = await product();
    const guestOrder = await order(null);
    // The email snapshot is the buyer's own address, which is exactly the shape
    // that would hand a stranger's files to whoever registers with it.
    await grant(entry.id, guestOrder.id, { email: buyer.email });

    expect((await library(buyer.cookie)).json()).toMatchObject({ downloads: [], total: 0 });
  });

  it("S5 200 🔴 — a lead grant with no order at all is not a purchase", async () => {
    const buyer = await asUser(app);
    const { entry } = await product();
    await grant(entry.id, null, { email: buyer.email });

    expect((await library(buyer.cookie)).json()).toMatchObject({ downloads: [], total: 0 });
  });

  it("S6 200 🔴 — a revoked grant is gone from the library and still in the table", async () => {
    const buyer = await asUser(app);
    const revoked = await boughtBy(buyer.id, { revokedAt: new Date() });

    expect((await library(buyer.cookie)).json().total).toBe(0);
    expect(
      await prisma.downloadGrant.findUniqueOrThrow({ where: { id: revoked.grant.id } }),
      "revocation is not deletion — the row is the record of what was sold",
    ).toBeTruthy();
  });

  it("S7 200 🔴 — a partially refunded order keeps its entitlement (AC5, the declared rule)", async () => {
    const buyer = await asUser(app);
    const { entry } = await product();
    const partial = await order(buyer.id, { refundedCents: 1000 });
    await grant(entry.id, partial.id);

    // Refunds are recorded against the ORDER with no allocation to lines, so
    // nothing here can tell whether the money returned was for the file or for
    // the postage beside it. The visible failure is the one the rule follows.
    expect((await library(buyer.cookie)).json().total).toBe(1);
  });

  it("S8 200 🔴 — the same file bought on two orders is two rows (AC6)", async () => {
    const buyer = await asUser(app);
    const { entry } = await product("twice.pdf");
    const first = await order(buyer.id);
    const second = await order(buyer.id);
    await grant(entry.id, first.id, { maxUses: 1 });
    await grant(entry.id, second.id, { maxUses: 9 });

    const body = (await library(buyer.cookie)).json();
    expect(body.total, "collapsing them would have to pick one allowance").toBe(2);
    expect(
      body.downloads.map((d: { orderId: string }) => d.orderId).sort(),
      "each row names its own order",
    ).toEqual([first.id, second.id].sort());
    expect(body.downloads.map((d: { maxUses: number }) => d.maxUses).sort()).toEqual([1, 9]);
  });

  it("S9 200 🔴 — an expired entitlement is listed, and says so (AC4)", async () => {
    const buyer = await asUser(app);
    await boughtBy(buyer.id, { expiresAt: new Date(Date.now() - 60_000) });

    const body = (await library(buyer.cookie)).json();
    expect(body.total, "hiding it is what would make expiry a dead end").toBe(1);
    expect(body.downloads[0]).toMatchObject({ expired: true, remainingUses: 3 });
  });

  it("S10 200 🔴 — an entitlement whose file has vanished is still owned", async () => {
    const buyer = await asUser(app);
    const { entry } = await product(null);
    const row = await order(buyer.id);
    await grant(entry.id, row.id);

    const body = (await library(buyer.cookie)).json();
    expect(body.total, "the buyer still owns what they paid for").toBe(1);
    expect(body.downloads[0]).toMatchObject({ fileName: null, contentType: null, sizeBytes: null });
    expect(body.downloads[0].orderNumber, "and the rest of the row is intact").toBe(
      row.orderNumber,
    );
  });

  it("S11 400 — the page bounds are the schema's, and each names its field", async () => {
    const buyer = await asUser(app);
    expectValidationError(await library(buyer.cookie, "?page=0"), "page");
    expectValidationError(await library(buyer.cookie, "?pageSize=0"), "pageSize");
    expectValidationError(await library(buyer.cookie, "?pageSize=101"), "pageSize");
  });

  it("S12 200 — an account that has bought nothing gets the page meta, not a bare array", async () => {
    const buyer = await asUser(app);
    expect((await library(buyer.cookie)).json()).toEqual({
      downloads: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
  });

  it("S13 401 — no credentials, then a garbage token", async () => {
    const anon = await library();
    expectError(anon, 401);
    expect(anon.json().error.details?.fields).toBeUndefined();
    expectError(await library("access_token=not-a-jwt"), 401);
  });

  it("S14 200 🔴 — nothing that opens the file, or names the buyer, leaves in the list", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id);
    const row = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });

    const res = await library(buyer.cookie);
    for (const [what, secret] of [
      ["the token hash", row.tokenHash],
      ["the email snapshot", row.email],
      ["the request ip", "203.0.113.9"],
      ["the storage key", bought.asset!.storageKey],
      ["the caller's id", buyer.id],
    ] as const) {
      expect(res.body, `${what} reached the library`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });
});

describe("POST /me/downloads/{id}/link — a capability mint, and four reasons that must read alike", () => {
  it("S1 200 — a fresh token, a new expiry, and the allowance untouched", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id);
    const before = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });

    const res = await mint(bought.grant.id, buyer.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(Object.keys(res.json()).sort()).toEqual([
      "expiresAt",
      "issueCount",
      "remainingUses",
      "url",
    ]);
    expect(res.json().url).toContain("token=");

    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });
    expect(after.tokenHash, "a new secret every time").not.toBe(before.tokenHash);
    expect(after.expiresAt.getTime()).toBeGreaterThan(before.expiresAt.getTime());
    expect(after.issueCount).toBe(before.issueCount + 1);
    expect(after.usedCount, "minting is not spending").toBe(before.usedCount);
  });

  it("S2 200 🔴 — a DIFFERENT input: minting again replaces rather than adds (AC2)", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id);

    await mint(bought.grant.id, buyer.cookie);
    const middle = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });
    const second = await mint(bought.grant.id, buyer.cookie);
    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });

    expect(after.tokenHash, "the previous token dies at this instant").not.toBe(middle.tokenHash);
    expect(second.json().issueCount).toBe(3);
    expect(
      await prisma.downloadGrant.count({ where: { id: bought.grant.id } }),
      "one row, one live token — a mint is not an issue of a second grant",
    ).toBe(1);
  });

  it("S3 200 🔴 — a spent download is still spent after a re-issue (AC3)", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id, { maxUses: 3, usedCount: 1 });

    const res = await mint(bought.grant.id, buyer.cookie);
    expect(res.json().remainingUses, "the allowance belongs to the PURCHASE, not to the link").toBe(
      2,
    );

    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });
    expect(after.usedCount, "a limit that reset on a new link would not be a limit at all").toBe(1);
  });

  it("S4 409 🔴 — a spent allowance answers 409, and mints nothing (AC3)", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id, { maxUses: 2, usedCount: 2, usedAt: new Date() });
    const before = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });

    expectError(await mint(bought.grant.id, buyer.cookie), 409);
    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });
    expect(after.tokenHash, "a refused mint must not have replaced the token").toBe(
      before.tokenHash,
    );
    expect(after.issueCount).toBe(before.issueCount);
  });

  it("S5 404 🔴 — four reasons to be invisible, one body (AC1)", async () => {
    const buyer = await asUser(app);
    const other = await asUser(app);
    const theirs = await boughtBy(other.id);
    const revoked = await boughtBy(buyer.id, { revokedAt: new Date() });
    const { entry } = await product();
    const lead = await grant(entry.id, null, { email: buyer.email });

    const answers = {
      "another buyer's entitlement": await mint(theirs.grant.id, buyer.cookie),
      "an id nobody has": await mint("cl00000000000000000000000", buyer.cookie),
      "a revoked grant": await mint(revoked.grant.id, buyer.cookie),
      "a lead grant with no order": await mint(lead.id, buyer.cookie),
    };
    for (const [what, res] of Object.entries(answers)) {
      expect(res.statusCode, `${what} answered something other than 404`).toBe(404);
    }
    // Against EACH OTHER, not merely against 404: a body differing by one word
    // for any of the four would be an oracle.
    const bodies = Object.values(answers).map((res) => res.json());
    for (const body of bodies) expect(body).toEqual(bodies[0]);

    const untouched = await prisma.downloadGrant.findUniqueOrThrow({
      where: { id: theirs.grant.id },
    });
    expect(untouched.issueCount, "and nothing of theirs was minted").toBe(1);
  });

  it("S6 404 🔴 — a guest's order mints nothing either (AC7)", async () => {
    const buyer = await asUser(app);
    const { entry } = await product();
    const guestOrder = await order(null);
    const row = await grant(entry.id, guestOrder.id, { email: buyer.email });

    expectError(await mint(row.id, buyer.cookie), 404);
    expect(
      (await prisma.downloadGrant.findUniqueOrThrow({ where: { id: row.id } })).issueCount,
    ).toBe(1);
  });

  it("S7 200 🔴 — an expired entitlement is re-mintable (AC4)", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id, { expiresAt: new Date(Date.now() - 60_000) });

    const res = await mint(bought.grant.id, buyer.cookie);
    expect(res.statusCode, "expiry is not a dead end").toBe(200);
    expect(new Date(res.json().expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(
      (
        await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } })
      ).expiresAt.getTime(),
    ).toBeGreaterThan(Date.now());
  });

  it("S8 401 — no credentials, then a garbage token, and nothing minted", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id);

    expectError(await mint(bought.grant.id), 401);
    expectError(await mint(bought.grant.id, "access_token=not-a-jwt"), 401);
    expect(
      (await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } })).issueCount,
    ).toBe(1);
  });

  it("S9 200 🔴 — the answer carries the capability and nothing else", async () => {
    const buyer = await asUser(app);
    const bought = await boughtBy(buyer.id);

    const res = await mint(bought.grant.id, buyer.cookie);
    const after = await prisma.downloadGrant.findUniqueOrThrow({ where: { id: bought.grant.id } });
    for (const [what, secret] of [
      ["the token HASH", after.tokenHash],
      ["the email snapshot", after.email],
      ["the storage key", bought.asset!.storageKey],
      ["the caller's id", buyer.id],
    ] as const) {
      expect(res.body, `${what} reached the mint's answer`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });

  it("S10 — the mint is metered and the list beside it is not (AC8)", async () => {
    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, { "x-rate-limit-tier"?: string }>>;
    };
    expect(
      spec.paths["/me/downloads/{id}/link"]!.post!["x-rate-limit-tier"],
      "a capability mint is not a write",
    ).toBe("metered");
    expect(spec.paths["/me/downloads"]!.get!["x-rate-limit-tier"]).toBe("authenticated-read");
  });
});
