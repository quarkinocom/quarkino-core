import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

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
const { seedCurrency, setFeature, makeCustomer, provisionWallet } =
  await import("../endpoint/wallet/_fixtures.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");

/**
 * A free-amount deposit when the instance's gateway is `offline` (M81 T81.8
 * AC13).
 *
 * T81.1 ran this as a characterisation test and recorded what it found: the
 * deposit opened a transaction nothing could ever credit, because the
 * operator's confirm acted only on an order. So the money was recorded as
 * received and the person had none of it. T81.8 made a top-up a payable kind
 * and gave every confirmation one settle, and this file now holds the
 * opposite: an operator's approval credits the wallet, once.
 */
describe("a free-amount deposit under payments_default_provider = offline (T81.8 AC13)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await seedCurrency();
    await setFeature("wallet", true);
    await prisma.setting.upsert({
      where: { key: "payments_default_provider" },
      update: { value: "offline" },
      create: {
        key: "payments_default_provider",
        group: "payments",
        label: "Default payment provider",
        type: "TEXT",
        value: "offline",
      },
    });
  });

  it("AC13 — an operator's approval credits the wallet once, and a second approval changes nothing", async () => {
    const customer = await makeCustomer(app, "payer@example.com");
    // The desk of a payment that is not an order's: `payments:review`, and
    // nothing of the shop's.
    const admin = await asAdminWithCapability(app, ["payments:review"]);
    const wallet = await provisionWallet(app, customer);

    const started = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: customer.cookie },
      payload: { amountMinor: 2500 },
    });
    expect(started.statusCode).toBe(201);
    // A session with nothing in it: no secret, no redirect, no instructions.
    expect(started.json().deposit).toMatchObject({ status: "PENDING", clientSecret: "" });

    const transaction = await prisma.paymentTransaction.findFirstOrThrow();
    expect(transaction).toMatchObject({
      providerKey: "offline",
      relatedType: "wallet_deposit",
      status: "PENDING",
      amountMinor: 2500,
    });

    const confirmed = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transaction.id}/confirm`,
      headers: { cookie: admin.cookie },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().transaction.status).toBe("CONFIRMED");

    // The money is recorded as received AND the person has it: the deposit is
    // PAID, linked to the one ledger entry that credited it.
    const deposit = await prisma.walletDeposit.findFirstOrThrow();
    expect(deposit.status).toBe("PAID");
    expect(deposit.creditedEntryId).not.toBeNull();
    expect((await walletRepo.getWalletSummary(wallet.id))?.settledMinor).toBe(2500);
    const credits = () =>
      prisma.walletLedgerEntry.count({
        where: { walletId: wallet.id, kind: "DEPOSIT", direction: "CREDIT" },
      });
    expect(await credits()).toBe(1);

    // A second approval is answered as the first was and credits nothing more.
    const again = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transaction.id}/confirm`,
      headers: { cookie: admin.cookie },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().transaction.status).toBe("CONFIRMED");
    expect((await walletRepo.getWalletSummary(wallet.id))?.settledMinor).toBe(2500);
    expect(await credits()).toBe(1);
    expect((await prisma.walletDeposit.findFirstOrThrow()).creditedEntryId).toBe(
      deposit.creditedEntryId,
    );
  });
});
