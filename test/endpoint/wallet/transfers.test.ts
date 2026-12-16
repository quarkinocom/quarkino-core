import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedCurrency, setFeature, makeCustomer } = await import("./_fixtures.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");

/**
 * Moving credit between a customer's own wallets (M30 T30.19, #588).
 *
 * ## 🔴 The assertion is the LEDGER, not the response
 *
 * A transfer's whole promise is that value is conserved: what leaves one wallet
 * arrives in the other, and nothing is created. A response body cannot show
 * that — it reports what the endpoint believes. So every scenario here reads the
 * `WalletLedgerEntry` rows back and sums them, which is the only place the claim
 * can be checked. The bundle's acceptance criterion says so explicitly, and it
 * is right to.
 *
 * S1 asserts the two legs sum to zero. That is stronger than asserting the two
 * balances: balances are materialised and a bug that wrote both of them
 * consistently while writing one ledger leg would satisfy a balance check and
 * leave the audit trail lying.
 *
 * ## Overdraw is asserted, not skipped — the bundle's AC 4 is stale
 *
 * The issue says to skip any overdraw scenario if #119 (BUG-WALLET-02) is still
 * open. **It is closed**, and the fix is in the code rather than only in the
 * label: `wallet.repository.ts` takes `pg_advisory_xact_lock(hashtext(...))`
 * per wallet and asserts the materialised `balanceMinor` against
 * `ledgerSettledSum` before writing. So S6 asserts the refusal properly.
 *
 * A skipped scenario linked to a closed issue reads as diligence for ever and
 * tests nothing, which is why this correction is written down rather than just
 * made.
 *
 * ## Cross-currency is a different endpoint wearing the same URL
 *
 * A same-currency move conserves value. A cross-currency move converts at a
 * snapshotted rate and charges a fee, so it deliberately does NOT conserve — the
 * fee is revenue. The arithmetic of that (the rate on both legs, the fee on top)
 * is held by `test/integration/wallet-transfer.test.ts` and is not restated
 * here; S7 asserts only the endpoint contract, that a missing rate is refused
 * rather than guessed.
 */
describe("POST /me/wallets/{id}/transfers — move credit between my wallets", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await seedCurrency("EUR", true);
    await seedCurrency("USD", false);
    await setFeature("wallet", true);
  });

  const transfer = (cookie: string, fromId: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/me/wallets/${fromId}/transfers`,
      headers: { cookie },
      payload,
    });

  const settled = async (walletId: string) =>
    (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;

  async function makeWallet(userId: string, currencyCode: string, creditMinor = 0) {
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: userId,
      currencyCode,
      code: `w-${currencyCode.toLowerCase()}-${Math.random().toString(36).slice(2, 9)}`,
      title: `${currencyCode} wallet`,
    });
    if (creditMinor > 0) {
      await walletRepo.appendEntry({
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: creditMinor,
        kind: "ADMIN_ADJUST",
        reason: "seed",
      });
    }
    return wallet;
  }

  /** The signed sum of every ledger leg written for these wallets. */
  async function ledgerSum(walletIds: string[]): Promise<number> {
    const rows = await prisma.walletLedgerEntry.findMany({
      where: { walletId: { in: walletIds } },
      select: { direction: true, amountMinor: true, kind: true },
    });
    return rows
      .filter((r) => r.kind !== "ADMIN_ADJUST")
      .reduce((sum, r) => sum + (r.direction === "CREDIT" ? r.amountMinor : -r.amountMinor), 0);
  }

  it("🔴 S1 — a same-currency move conserves value: the two legs sum to zero", async () => {
    const customer = await makeCustomer(app, "mover@example.com");
    const from = await makeWallet(customer.id, "EUR", 50_000);
    const to = await makeWallet(customer.id, "EUR");

    const res = await transfer(customer.cookie, from.id, {
      toWalletId: to.id,
      amountMinor: 20_000,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);

    expect(await settled(from.id)).toBe(30_000);
    expect(await settled(to.id)).toBe(20_000);
    // 🔴 The ledger, not the balances. A bug that wrote both materialised
    // balances consistently while writing one leg would pass a balance check
    // and leave the audit trail lying.
    expect(await ledgerSum([from.id, to.id]), "the transfer created or destroyed value").toBe(0);

    const legs = await prisma.walletLedgerEntry.findMany({
      where: { walletId: { in: [from.id, to.id] }, kind: { not: "ADMIN_ADJUST" } },
    });
    expect(legs).toHaveLength(2);
    expect(legs.filter((l) => l.direction === "DEBIT")).toHaveLength(1);
    expect(legs.filter((l) => l.direction === "CREDIT")).toHaveLength(1);
    expect(legs.every((l) => l.amountMinor === 20_000)).toBe(true);
  });

  it("S2 — a second, different input: moving the whole balance leaves zero, not negative", async () => {
    const customer = await makeCustomer(app, "whole@example.com");
    const from = await makeWallet(customer.id, "EUR", 15_000);
    const to = await makeWallet(customer.id, "EUR");

    const res = await transfer(customer.cookie, from.id, {
      toWalletId: to.id,
      amountMinor: 15_000,
    });
    expect(res.statusCode).toBe(201);
    expect(await settled(from.id)).toBe(0);
    expect(await settled(to.id)).toBe(15_000);
    expect(await ledgerSum([from.id, to.id])).toBe(0);
  });

  it("🔴 S3 — a source wallet that is not mine is a 404, and moves nothing", async () => {
    const owner = await makeCustomer(app, "owner-tr@example.com");
    const stranger = await makeCustomer(app, "stranger-tr@example.com");
    const theirs = await makeWallet(owner.id, "EUR", 50_000);
    const mine = await makeWallet(stranger.id, "EUR");

    expectError(
      await transfer(stranger.cookie, theirs.id, { toWalletId: mine.id, amountMinor: 10_000 }),
      404,
    );
    // 🔴 Nothing moved. This is the scenario that would let one customer drain
    // another's store credit into their own wallet.
    expect(await settled(theirs.id)).toBe(50_000);
    expect(await settled(mine.id)).toBe(0);
    expect(await ledgerSum([theirs.id, mine.id])).toBe(0);
  });

  it("🔴 S4 — a DESTINATION that is not mine is refused, and moves nothing", async () => {
    const me = await makeCustomer(app, "me-tr@example.com");
    const other = await makeCustomer(app, "other-tr@example.com");
    const mine = await makeWallet(me.id, "EUR", 50_000);
    const theirs = await makeWallet(other.id, "EUR");

    const res = await transfer(me.cookie, mine.id, { toWalletId: theirs.id, amountMinor: 10_000 });
    // 🔴 The destination is checked too, by the SAME `requireUsableOwnWallet`
    // the source goes through — so it is the same 404. Checking only the source
    // would let a customer PUSH their credit into a stranger's wallet: the same
    // hole pointing the other way, and the one an owner-scoped READ never
    // covers, because nothing is being read.
    expectError(res, 404);
    expect(await settled(mine.id)).toBe(50_000);
    expect(await settled(theirs.id)).toBe(0);
  });

  it("S5 — the same wallet as source and destination is refused", async () => {
    const customer = await makeCustomer(app, "self@example.com");
    const wallet = await makeWallet(customer.id, "EUR", 10_000);

    expectError(
      await transfer(customer.cookie, wallet.id, { toWalletId: wallet.id, amountMinor: 1_000 }),
      422,
    );
    expect(await settled(wallet.id)).toBe(10_000);
    expect(await ledgerSum([wallet.id])).toBe(0);
  });

  it("🔴 S6 — more than the balance is a 409, and the balance stays non-negative", async () => {
    // AC 4 of #588 says to skip this if #119 is open. #119 is CLOSED and the
    // per-wallet advisory lock plus the balance/ledger assertion are in the
    // repository, so it is asserted rather than skipped.
    const customer = await makeCustomer(app, "overdraw@example.com");
    const from = await makeWallet(customer.id, "EUR", 5_000);
    const to = await makeWallet(customer.id, "EUR");

    expectError(
      await transfer(customer.cookie, from.id, { toWalletId: to.id, amountMinor: 5_001 }),
      409,
    );
    expect(await settled(from.id), "the balance went negative").toBe(5_000);
    expect(await settled(to.id)).toBe(0);
    expect(await ledgerSum([from.id, to.id])).toBe(0);
  });

  it("S7 — a cross-currency move with no rate is refused rather than guessed", async () => {
    const customer = await makeCustomer(app, "fx@example.com");
    const from = await makeWallet(customer.id, "EUR", 50_000);
    const to = await makeWallet(customer.id, "USD");

    const res = await transfer(customer.cookie, from.id, {
      toWalletId: to.id,
      amountMinor: 10_000,
    });
    // No ExchangeRate row exists. Converting at 1:1 would be the dangerous
    // default — it silently invents an exchange rate on a money move.
    expectError(res, 422);
    expect(await settled(from.id)).toBe(50_000);
    expect(await settled(to.id)).toBe(0);
  });

  it("S8 — a non-positive amount, a missing destination and a stray property are refused", async () => {
    const customer = await makeCustomer(app, "badbody-tr@example.com");
    const from = await makeWallet(customer.id, "EUR", 10_000);
    const to = await makeWallet(customer.id, "EUR");

    // A non-positive amount is refused by the service before either wallet is
    // read — `BadRequestError`, so 400 rather than the schema's own 400.
    expectError(
      await transfer(customer.cookie, from.id, { toWalletId: to.id, amountMinor: 0 }),
      400,
    );
    expectValidationError(
      await transfer(customer.cookie, from.id, { amountMinor: 1_000 }),
      "toWalletId",
    );
    expectValidationError(
      await transfer(customer.cookie, from.id, {
        toWalletId: to.id,
        amountMinor: 1_000,
        fee: 0,
      }),
    );
    expect(await settled(from.id)).toBe(10_000);
    expect(await ledgerSum([from.id, to.id])).toBe(0);
  });

  it("S9 — no credentials and a garbage token are both 401", async () => {
    const customer = await makeCustomer(app, "auth-tr@example.com");
    const from = await makeWallet(customer.id, "EUR", 10_000);
    const to = await makeWallet(customer.id, "EUR");

    expectError(
      await app.inject({
        method: "POST",
        url: `/me/wallets/${from.id}/transfers`,
        payload: { toWalletId: to.id, amountMinor: 1_000 },
      }),
      401,
    );
    expectError(
      await transfer("access_token=rubbish", from.id, { toWalletId: to.id, amountMinor: 1_000 }),
      401,
    );
    expect(await settled(from.id)).toBe(10_000);
  });

  it("🔴 S10 — with the wallet feature off, a transfer 404s and moves nothing", async () => {
    const customer = await makeCustomer(app, "gated-tr@example.com");
    const from = await makeWallet(customer.id, "EUR", 10_000);
    const to = await makeWallet(customer.id, "EUR");
    await setFeature("wallet", false);

    expectError(
      await transfer(customer.cookie, from.id, { toWalletId: to.id, amountMinor: 1_000 }),
      404,
    );
    expect(await settled(from.id)).toBe(10_000);
    expect(await ledgerSum([from.id, to.id])).toBe(0);
  });

  const KEY = "5f0c2a52-7a1d-4a0e-9d53-1f8f6f0f3c21";
  const transferWithKey = (
    cookie: string,
    fromId: string,
    key: string,
    payload: Record<string, unknown>,
  ) =>
    app.inject({
      method: "POST",
      url: `/me/wallets/${fromId}/transfers`,
      headers: { cookie, "idempotency-key": key },
      payload,
    });

  it("🔴 S11 — a repeat with the same Idempotency-Key moves the money once", async () => {
    const customer = await makeCustomer(app, "repeat-tr@example.com");
    const from = await makeWallet(customer.id, "EUR", 50_000);
    const to = await makeWallet(customer.id, "EUR");
    const payload = { toWalletId: to.id, amountMinor: 20_000 };

    const first = await transferWithKey(customer.cookie, from.id, KEY, payload);
    const again = await transferWithKey(customer.cookie, from.id, KEY, payload);

    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.body).toBe(first.body);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    // 🔴 The ledger, again: a replayed answer over a second pair of legs would
    // read exactly like this one.
    expect(await settled(from.id)).toBe(30_000);
    expect(await settled(to.id)).toBe(20_000);
    expect(
      await prisma.walletLedgerEntry.count({ where: { walletId: { in: [from.id, to.id] } } }),
      "the seed credit and exactly one pair of legs",
    ).toBe(3);

    // Without the key the same request is a second transfer, as it always was.
    const plain = await transfer(customer.cookie, from.id, payload);
    expect(plain.statusCode).toBe(201);
    expect(await settled(from.id)).toBe(10_000);
  });

  it("S12 — the same key with another amount is 422, and moves nothing more", async () => {
    const customer = await makeCustomer(app, "reuse-tr@example.com");
    const from = await makeWallet(customer.id, "EUR", 50_000);
    const to = await makeWallet(customer.id, "EUR");

    await transferWithKey(customer.cookie, from.id, KEY, { toWalletId: to.id, amountMinor: 1_000 });
    const res = await transferWithKey(customer.cookie, from.id, KEY, {
      toWalletId: to.id,
      amountMinor: 2_000,
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.key).toBe("idempotency.key_reused");
    expect(await settled(from.id)).toBe(49_000);
  });

  it("S13 — a refusal is the answer to that key: the repeat is the same 409", async () => {
    const customer = await makeCustomer(app, "refused-tr@example.com");
    const from = await makeWallet(customer.id, "EUR", 1_000);
    const to = await makeWallet(customer.id, "EUR");
    const payload = { toWalletId: to.id, amountMinor: 5_000 };

    const first = await transferWithKey(customer.cookie, from.id, KEY, payload);
    expectError(first, 409);
    // Funds arrive. The same key is still the attempt that was refused; a new
    // attempt is a new key.
    await walletRepo.appendEntry({
      walletId: from.id,
      direction: "CREDIT",
      amountMinor: 10_000,
      kind: "ADMIN_ADJUST",
      reason: "seed",
    });
    const again = await transferWithKey(customer.cookie, from.id, KEY, payload);
    expect(again.statusCode).toBe(409);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(await settled(from.id)).toBe(11_000);

    const fresh = await transferWithKey(
      customer.cookie,
      from.id,
      "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
      payload,
    );
    expect(fresh.statusCode).toBe(201);
    expect(await settled(from.id)).toBe(6_000);
  });
});
