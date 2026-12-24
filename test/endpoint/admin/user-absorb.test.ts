import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { changedTables, tableDigests } = await import("../../helpers/table-fingerprint.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { bustCurrencyConfigCache } = await import("../../../src/lib/cache/currency-cache.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { appendEntry, ensureWallet, placeHold, releaseHold } =
  await import("../../../src/repositories/wallet/wallet.repository.js");

type Actor = import("../../helpers/actors.js").Actor;
type Capability = import("../../helpers/actors.js").GrantableCapability;

/**
 * An operator's merge of two accounts (M81 T81.12). What a merge does to each
 * table is `test/integration/account-merge.test.ts`; this file is the door:
 * who may open it, what it refuses, and that a refusal wrote nothing.
 *
 * "Wrote nothing" is asserted over every table. Two tables are written by the
 * door itself before a refusal is decided and are left out of the comparison,
 * each named with what writes it.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet"] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyConfigCache();
  await setFeature("wallet", true);
});

/** An operator with these capabilities and a fresh step-up, and the same without one. */
async function operator(capabilities: readonly Capability[] = ["users:merge"]) {
  const actor = await asAdminWithCapability(app, capabilities);
  const stepUp = await mintStepUpToken(app, actor.id);
  return { ...actor, fresh: `${actor.cookie}; step_up=${stepUp.token}`, stale: actor.cookie };
}

const absorb = (cookie: string | undefined, intoId: string, body: unknown) =>
  app.inject({
    method: "POST",
    url: `/admin/users/${intoId}/absorb`,
    headers: cookie ? { cookie } : {},
    payload: body as Record<string, unknown>,
  });

async function credit(userId: string, amountMinor: number) {
  const wallet = await ensureWallet({
    ownerUserId: userId,
    currencyCode: "EUR",
    code: "main-eur",
    title: "Main",
    isDefault: true,
  });
  await appendEntry({
    walletId: wallet.id,
    direction: "CREDIT",
    amountMinor,
    kind: "ADMIN_ADJUST",
  });
  return wallet;
}

/** Two customers, each with a balance, and a session of the one to be absorbed. */
async function pair(): Promise<{
  from: Actor;
  into: Actor;
  fromWalletId: string;
  intoWalletId: string;
}> {
  const from = await asUser(app, { email: "from@example.com" });
  const into = await asUser(app, { email: "into@example.com" });
  const fromWallet = await credit(from.id, 1_500);
  const intoWallet = await credit(into.id, 10_000);
  return { from, into, fromWalletId: fromWallet.id, intoWalletId: intoWallet.id };
}

/** Every table but the two a request writes on its way to being refused. */
const snapshot = async () => {
  const digests = await tableDigests(prisma);
  // A refused request is still a request: the limiter counts it, and a refused
  // permission is itself recorded.
  for (const table of ["audit_logs", "abuse_counters"]) digests.delete(table);
  return digests;
};
const unchangedSince = async (before: Map<string, string>) =>
  expect(changedTables(before, await snapshot())).toEqual([]);

const REASON = "the customer showed both accounts are theirs";

describe("POST /admin/users/{id}/absorb — dryRun (#222)", () => {
  const dry = (cookie: string | undefined, intoId: string, fromUserId: string) =>
    absorb(cookie, intoId, { fromUserId, reason: REASON, dryRun: true });

  it("🔴 answers what the merge then does, writes nothing and tells nobody", async () => {
    const admin = await operator();
    const { from, into } = await pair();
    for (const line1 of ["1 Low Road", "2 Low Road"]) {
      await prisma.address.create({
        data: { userId: from.id, address1: line1, city: "Rome", zip: "1", countryCode: "IT" },
      });
    }
    const before = await snapshot();
    const res = await dry(admin.fresh, into.id, from.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      absorbed: true,
      dryRun: true,
      steps: { "kernel.contact_details": { addressesMoved: 2 } },
    });
    await unchangedSince(before);
    expect(await prisma.auditLog.count({ where: { action: AuditAction.UserAbsorbed } })).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();

    const real = await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: REASON });
    expect(real.json()).toEqual({ ...res.json(), dryRun: false });
    // Done already: the dry run says so, as the merge would.
    expect((await dry(admin.fresh, into.id, from.id)).json()).toMatchObject({
      absorbed: false,
      moved: {},
      steps: {},
      dryRun: true,
    });
  });

  it("is refused where the merge is, and asks for the same step-up", async () => {
    const admin = await operator();
    const { from, into, fromWalletId } = await pair();
    const { hold } = await placeHold({ walletId: fromWalletId, amountMinor: 100 });
    const before = await snapshot();
    const blocked = expectError(await dry(admin.fresh, into.id, from.id), 409, "CONFLICT");
    expect(blocked.key).toBe("account.merge_blocked");
    expectError(await dry(admin.stale, into.id, from.id), 403);
    await unchangedSince(before);
    await releaseHold(hold.id);
    expect((await dry(admin.fresh, into.id, from.id)).statusCode).toBe(200);
  });
});

describe("POST /admin/users/{id}/absorb — one account absorbs another", () => {
  it("S1 200 — a customer absorbs a customer: the balance through two ledger entries, a tombstone that names its survivor, no live session, one audit entry", async () => {
    const admin = await operator();
    const { from, into, fromWalletId, intoWalletId } = await pair();
    // A session of each, as rows: the helper's cookie is a token and no row.
    for (const userId of [from.id, into.id]) {
      await prisma.refreshToken.create({
        data: { userId, tokenHash: `hash-${userId}`, expiresAt: new Date(Date.now() + 86_400_000) },
      });
    }

    const res = await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: REASON });

    expect(res.statusCode).toBe(200);
    // S12 — two ids, two flags and counts: nothing of either person.
    expect(res.json()).toEqual({
      fromUserId: from.id,
      intoUserId: into.id,
      absorbed: true,
      moved: expect.any(Object),
      steps: expect.any(Object),
      dryRun: false,
    });

    const wallets = await prisma.wallet.findMany({
      where: { id: { in: [fromWalletId, intoWalletId] } },
    });
    expect(Object.fromEntries(wallets.map((w) => [w.id, w.balanceMinor]))).toEqual({
      [fromWalletId]: 0,
      [intoWalletId]: 11_500,
    });
    const entries = await prisma.walletLedgerEntry.findMany({
      where: { kindKey: { in: ["ACCOUNT_MERGE_OUT", "ACCOUNT_MERGE_IN"] } },
      orderBy: { direction: "asc" },
    });
    expect(entries.map((e) => [e.walletId, e.direction, e.amountMinor])).toEqual([
      [intoWalletId, "CREDIT", 1_500],
      [fromWalletId, "DEBIT", 1_500],
    ]);

    const tombstone = await prisma.user.findUniqueOrThrow({ where: { id: from.id } });
    expect(tombstone).toMatchObject({ mergedIntoId: into.id, status: "DISABLED" });
    expect(tombstone.deletedAt).toBeInstanceOf(Date);
    expect(tombstone.email).not.toBe("from@example.com");
    expect(await prisma.refreshToken.count({ where: { userId: from.id, revokedAt: null } })).toBe(
      0,
    );
    // The survivor keeps its own session, and is who it was.
    expect(await prisma.refreshToken.count({ where: { userId: into.id, revokedAt: null } })).toBe(
      1,
    );
    expect(await prisma.user.findUniqueOrThrow({ where: { id: into.id } })).toMatchObject({
      email: "into@example.com",
      status: "ACTIVE",
      mergedIntoId: null,
    });

    const audits = await prisma.auditLog.findMany({ where: { action: AuditAction.UserAbsorbed } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: admin.id, targetId: into.id });
    expect(audits[0]!.metadata).toMatchObject({
      fromUserId: from.id,
      intoUserId: into.id,
      actorKind: "admin",
      reason: REASON,
    });

    // The absorbed account's own session opens nothing any more.
    const me = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: from.cookie },
    });
    expect(me.statusCode).toBe(401);
  });

  it("S2 200, S13 — a different input: no wallet on the absorbed side, and an address that is then read on the survivor's detail", async () => {
    const admin = await operator(["users:merge", "users:manage"]);
    const from = await asUser(app, { email: "from@example.com" });
    const into = await asUser(app, { email: "into@example.com" });
    await prisma.address.create({
      data: {
        userId: from.id,
        address1: "Via Roma 1",
        city: "Milano",
        zip: "20100",
        countryCode: "IT",
      },
    });

    const res = await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: REASON });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ absorbed: true });
    expect(await prisma.walletLedgerEntry.count()).toBe(0);
    expect((await prisma.address.findFirstOrThrow()).userId).toBe(into.id);
    const addresses = await app.inject({
      method: "GET",
      url: `/admin/users/${into.id}/addresses`,
      headers: { cookie: admin.cookie },
    });
    expect(addresses.statusCode).toBe(200);
    expect(JSON.stringify(addresses.json())).toContain("Via Roma 1");
    const gone = await app.inject({
      method: "GET",
      url: `/admin/users/${from.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(gone.statusCode).toBe(410);
    expect(gone.json().error.details).toEqual({ mergedIntoId: into.id });
  });

  it("S14 200 — review A3: the surviving account is told of an operator's merge too, and a second factor on it does not refuse an operator", async () => {
    const admin = await operator();
    const { from, into } = await pair();
    // What refuses a merge on a provider's word (`account-merge.test.ts`): an
    // operator is a named person behind a step-up, on the audit trail.
    await prisma.user.update({
      where: { id: into.id },
      data: { twoFactorEnabledAt: new Date(), twoFactorSecret: "boxed-totp-secret" },
    });

    const res = await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: REASON });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ absorbed: true });
    const told = notifyMock.notify.mock.calls.filter(
      ([event]) => event === "account.absorbed_another",
    );
    expect(told).toHaveLength(1);
    expect(told[0]![2]).toEqual({
      accounts: into.id,
      dedupeKey: `account-absorbed-${from.id}`,
    });
    // No identity moved: a dash, which reads the same in every language.
    expect(told[0]![1]).toMatchObject({ identities: "—" });
  });

  it("S3 200 — the same request again answers `absorbed: false` and no table changed", async () => {
    const admin = await operator();
    const { from, into, intoWalletId } = await pair();
    const body = { fromUserId: from.id, reason: REASON };
    expect((await absorb(admin.fresh, into.id, body)).statusCode).toBe(200);
    const before = await snapshot();

    const again = await absorb(admin.fresh, into.id, body);

    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({
      fromUserId: from.id,
      intoUserId: into.id,
      absorbed: false,
      moved: {},
      steps: {},
      dryRun: false,
    });
    await unchangedSince(before);
    expect(
      (await prisma.wallet.findUniqueOrThrow({ where: { id: intoWalletId } })).balanceMinor,
    ).toBe(11_500);
    expect(await prisma.auditLog.count({ where: { action: AuditAction.UserAbsorbed } })).toBe(1);
  });

  it("S4 400 — a body without `fromUserId`, without a reason, with a reason past 500 characters, or with a field nobody declared, names the field and no table changed", async () => {
    const admin = await operator();
    const { from, into } = await pair();
    const before = await snapshot();

    expectValidationError(await absorb(admin.fresh, into.id, { reason: REASON }), "fromUserId");
    expectValidationError(await absorb(admin.fresh, into.id, { fromUserId: from.id }), "reason");
    expectValidationError(
      await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: "x".repeat(501) }),
      "reason",
    );
    const extra = await absorb(admin.fresh, into.id, {
      fromUserId: from.id,
      reason: REASON,
      keep: "from",
    });
    expect(extra.statusCode).toBe(400);
    // A reason of spaces passes the schema's length and is refused by the service.
    const blank = await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: "   " });
    expect(expectError(blank, 400, "BAD_REQUEST").key).toBe("account.merge_reason_required");
    await unchangedSince(before);
  });

  it("S5 401 — nobody signed in, and a token that is not one", async () => {
    const { from, into } = await pair();
    const body = { fromUserId: from.id, reason: REASON };
    expectError(await absorb(undefined, into.id, body), 401);
    expectError(await absorb("access_token=not-a-token", into.id, body), 401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: from.id } })).mergedIntoId).toBe(
      null,
    );
  });

  it("S6 403 — `users:manage` with a fresh step-up does not reach it: only `users:merge` does, and no table changed", async () => {
    const admin = await operator(["users:manage"]);
    const { from, into } = await pair();
    const before = await snapshot();

    const res = await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: REASON });

    expectError(res, 403, "FORBIDDEN");
    await unchangedSince(before);
  });

  it("S7 403 — `users:merge` with a stale step-up is answered the challenge, not a flat refusal, and no table changed", async () => {
    const admin = await operator();
    const { from, into } = await pair();
    const before = await snapshot();

    const res = await absorb(admin.stale, into.id, { fromUserId: from.id, reason: REASON });

    expectError(res, 403, "STEP_UP_REQUIRED");
    await unchangedSince(before);
    // The same operator, having proved themselves, is let through: it was the wall.
    expect(
      (await absorb(admin.fresh, into.id, { fromUserId: from.id, reason: REASON })).statusCode,
    ).toBe(200);
  });

  it("S8 403 — the operator's own account is on neither side, and no table changed", async () => {
    const admin = await operator();
    const { from, into } = await pair();
    const before = await snapshot();

    const absorbing = await absorb(admin.fresh, admin.id, { fromUserId: from.id, reason: REASON });
    const absorbed = await absorb(admin.fresh, into.id, { fromUserId: admin.id, reason: REASON });

    for (const res of [absorbing, absorbed]) {
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("account.merge_refused");
      expect(String(res.json().error.message)).toContain("own_account");
    }
    await unchangedSince(before);
  });

  it("S9 403 — an administrator is on neither side: absorbed, or absorbing, and no table changed", async () => {
    const admin = await operator();
    const other = await asAdminWithCapability(app, ["users:manage"], {
      email: "staff@example.com",
    });
    const { from, into } = await pair();
    const before = await snapshot();

    const absorbed = await absorb(admin.fresh, into.id, { fromUserId: other.id, reason: REASON });
    const absorbing = await absorb(admin.fresh, other.id, { fromUserId: from.id, reason: REASON });

    for (const res of [absorbed, absorbing]) {
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("account.merge_refused");
      expect(String(res.json().error.message)).toContain("administrator");
    }
    await unchangedSince(before);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).status).toBe(
      "ACTIVE",
    );
  });

  it("S10 404 — an id nobody has, absorbing or absorbed, is user.not_found and no table changed", async () => {
    const admin = await operator();
    const { from, into } = await pair();
    const before = await snapshot();

    const noSurvivor = await absorb(admin.fresh, "no-such-user", {
      fromUserId: from.id,
      reason: REASON,
    });
    const noAbsorbed = await absorb(admin.fresh, into.id, {
      fromUserId: "no-such-user",
      reason: REASON,
    });

    expect(expectError(noSurvivor, 404, "NOT_FOUND").key).toBe("user.not_found");
    expect(expectError(noAbsorbed, 404, "NOT_FOUND").key).toBe("user.not_found");
    await unchangedSince(before);
  });

  it("S11 409 — an active hold on the absorbed account's balance blocks the merge naming its reason, no table changed, and with the hold released the same request is 200", async () => {
    const admin = await operator();
    const { from, into, fromWalletId, intoWalletId } = await pair();
    const { hold } = await placeHold({ walletId: fromWalletId, amountMinor: 300 });
    const before = await snapshot();
    const body = { fromUserId: from.id, reason: REASON };

    const blocked = await absorb(admin.fresh, into.id, body);

    expect(expectError(blocked, 409, "CONFLICT").key).toBe("account.merge_blocked");
    expect(String(blocked.json().error.message)).toContain("wallet_hold");
    await unchangedSince(before);

    await releaseHold(hold.id);
    expect((await absorb(admin.fresh, into.id, body)).statusCode).toBe(200);
    expect(
      (await prisma.wallet.findUniqueOrThrow({ where: { id: intoWalletId } })).balanceMinor,
    ).toBe(11_500);
  });
});
