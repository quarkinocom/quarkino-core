import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-166 — a customer's move between wallets cannot pass a freeze that lands
 * after the status was read.
 *
 * The service read both wallets' status, then the repository took the wallets'
 * locks and moved the money without looking again. A freeze that committed in
 * between was passed. Here the freeze is a writer in flight: it holds the
 * wallet's lock (the lock every move of its money takes), the transfer is
 * started and is waiting on that lock after its own read said ACTIVE, and the
 * freeze commits before the lock is given up. A guard that is not made under the
 * lock sees the old status and moves the money.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { seedCurrency, setFeature, makeCustomer } = await import("../endpoint/wallet/_fixtures.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");

describe("POST /me/wallets/{id}/transfers — F-166: the freeze is checked under the lock", () => {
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

  async function wallet(userId: string, currencyCode: string, creditMinor = 0) {
    const created = await walletRepo.ensureWallet({
      ownerUserId: userId,
      currencyCode,
      code: `w-${currencyCode.toLowerCase()}-${Math.random().toString(36).slice(2, 9)}`,
      title: `${currencyCode} wallet`,
    });
    if (creditMinor > 0) {
      await walletRepo.appendEntry({
        walletId: created.id,
        direction: "CREDIT",
        amountMinor: creditMinor,
        kind: "ADMIN_ADJUST",
        reason: "seed",
      });
    }
    return created;
  }

  /** Waits until a statement of the database is waiting on an advisory lock. */
  async function untilSomeoneWaitsOnALock(): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const waiting = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
         WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'`;
      if (Number(waiting[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("the transfer never reached the wallet's lock");
  }

  /**
   * A freeze in flight: it holds the wallet's lock, says so, waits for the
   * transfer to be queued behind it, and commits the freeze.
   */
  async function freezeWhileATransferWaits(walletId: string, transfer: () => Promise<unknown>) {
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    let queued!: () => void;
    const transferQueued = new Promise<void>((resolve) => (queued = resolve));
    const freezer = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:${walletId}`}))`;
      held();
      await transferQueued;
      await tx.wallet.update({ where: { id: walletId }, data: { status: "FROZEN" } });
    });
    await holding;
    const answered = transfer();
    await untilSomeoneWaitsOnALock();
    queued();
    await freezer;
    return answered;
  }

  const post = (cookie: string, fromId: string, payload: Record<string, unknown>) => () =>
    app.inject({
      method: "POST",
      url: `/me/wallets/${fromId}/transfers`,
      headers: { cookie },
      payload,
    });

  const refusedAsFrozen = (res: { statusCode: number; body: string }) => {
    expect(
      res.statusCode,
      "the move read ACTIVE, waited on the lock while the wallet was frozen, and moved the money anyway",
    ).toBe(422);
    expect(res.body).toContain("wallet.frozen");
  };

  it("🔴 F-166: a same-currency transfer that was waiting behind a freeze moves nothing", async () => {
    const customer = await makeCustomer(app, "freeze-race@example.com");
    const from = await wallet(customer.id, "EUR", 10_000);
    const to = await wallet(customer.id, "EUR");

    const res = (await freezeWhileATransferWaits(
      from.id,
      post(customer.cookie, from.id, { toWalletId: to.id, amountMinor: 4_000 }),
    )) as { statusCode: number; body: string };

    refusedAsFrozen(res);
    expect((await walletRepo.getWalletSummary(from.id))?.settledMinor).toBe(10_000);
    expect((await walletRepo.getWalletSummary(to.id))?.settledMinor).toBe(0);
    expect(await prisma.walletLedgerEntry.count({ where: { transferId: { not: null } } })).toBe(0);
  });

  it("🔴 F-166: nor does a conversion out of a wallet frozen meanwhile", async () => {
    await prisma.exchangeRate.create({
      data: {
        fromCode: "EUR",
        toCode: "USD",
        rate: "1.1",
        effectiveAt: new Date(Date.now() - 60_000),
      },
    });
    const customer = await makeCustomer(app, "freeze-race-fx@example.com");
    const eur = await wallet(customer.id, "EUR", 10_000);
    const usd = await wallet(customer.id, "USD");

    // The source frozen while the conversion waits.
    refusedAsFrozen(
      (await freezeWhileATransferWaits(
        eur.id,
        post(customer.cookie, eur.id, { toWalletId: usd.id, amountMinor: 3_000 }),
      )) as { statusCode: number; body: string },
    );
    expect((await walletRepo.getWalletSummary(eur.id))?.settledMinor).toBe(10_000);
    expect(await prisma.walletLedgerEntry.count({ where: { transferId: { not: null } } })).toBe(0);
  });

  it("🔴 F-166: a transfer INTO a wallet frozen meanwhile is refused too", async () => {
    const customer = await makeCustomer(app, "freeze-race-to@example.com");
    const from = await wallet(customer.id, "EUR", 10_000);
    const to = await wallet(customer.id, "EUR");

    refusedAsFrozen(
      (await freezeWhileATransferWaits(
        to.id,
        post(customer.cookie, from.id, { toWalletId: to.id, amountMinor: 4_000 }),
      )) as { statusCode: number; body: string },
    );
    expect((await walletRepo.getWalletSummary(from.id))?.settledMinor).toBe(10_000);
  });
});
