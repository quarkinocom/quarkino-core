import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.17d — wallet top-ups (deposits). Proves a deposit rides the payment
 * seam money-safely: starting one opens a PENDING deposit + transaction but
 * credits nothing; only a confirmed payment credits the wallet, EXACTLY once (a
 * redelivered webhook never doubles it); a declined card leaves it open and a cancelled
 * payment never credits (review P1); and a
 * wrong-owner/frozen wallet or a non-positive amount is refused.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { handleStripeEvent } = await import("../../src/services/payments/stripe-webhook.service.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");

describe("wallet deposits (T29.17d)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    mockStripe.createPaymentIntent.mockResolvedValue({
      id: "pi_dep_1",
      clientSecret: "cs_dep_1",
      status: "requires_payment_method",
    });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
  });

  async function makeCustomer(email = "buyer@x.com") {
    const user = await prisma.user.create({ data: { email } });
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
      isDefault: true,
    });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    return { user, wallet, cookie };
  }

  const startDeposit = (cookie: string, walletId: string, amountMinor: number) =>
    app.inject({
      method: "POST",
      url: `/me/wallets/${walletId}/deposits`,
      headers: { cookie },
      payload: { amountMinor },
    });

  const balanceOf = async (walletId: string) =>
    (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;

  it("starts a top-up: a PENDING deposit + transaction, wallet not yet credited", async () => {
    const { wallet, cookie } = await makeCustomer();
    const res = await startDeposit(cookie, wallet.id, 50000);
    expect(res.statusCode).toBe(201);
    const deposit = res.json().deposit;
    expect(deposit.status).toBe("PENDING");
    expect(deposit.amountMinor).toBe(50000);
    expect(deposit.clientSecret).toBe("cs_dep_1");

    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row.status).toBe("PENDING");
    expect(row.paymentIntentId).toBe("pi_dep_1");
    // A gateway-agnostic transaction records the attempt against the deposit.
    const txn = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedType: "wallet_deposit", relatedId: deposit.depositId },
    });
    expect(txn.status).toBe("PENDING");
    // Nothing credited until the payment confirms.
    expect(await balanceOf(wallet.id)).toBe(0);
  });

  it("a confirmed payment credits the wallet once; a redelivery does not double it", async () => {
    const { wallet, cookie } = await makeCustomer();
    const deposit = (await startDeposit(cookie, wallet.id, 50000)).json().deposit;

    const event = {
      id: "evt_1",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_dep_1",
          // What Stripe says it received: the settlement compares it (M81 T81.8).
          amount_received: 50000,
          currency: "eur",
          metadata: { depositId: deposit.depositId },
        },
      },
    };
    await handleStripeEvent(event);

    const paid = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(paid.status).toBe("PAID");
    expect(paid.creditedEntryId).not.toBeNull();
    expect(await balanceOf(wallet.id)).toBe(50000);
    expect(
      await prisma.walletLedgerEntry.count({
        where: { walletId: wallet.id, kind: "DEPOSIT", direction: "CREDIT" },
      }),
    ).toBe(1);

    // Redelivery of the same event: idempotent, no second credit.
    await handleStripeEvent(event);
    expect(await balanceOf(wallet.id)).toBe(50000);
    expect(
      await prisma.walletLedgerEntry.count({
        where: { walletId: wallet.id, kind: "DEPOSIT", direction: "CREDIT" },
      }),
    ).toBe(1);
  });

  it("🔴 F-646: money confirmed for a deposit lands in a wallet frozen meanwhile", async () => {
    // A frozen wallet gives nothing out and still receives. The deposit was
    // opened while the wallet was active; the freeze came before the gateway
    // delivered, and the ledger credits it all the same.
    const { wallet, cookie } = await makeCustomer("frozen-credit@x.com");
    const deposit = (await startDeposit(cookie, wallet.id, 50000)).json().deposit;
    await prisma.wallet.update({ where: { id: wallet.id }, data: { status: "FROZEN" } });

    await handleStripeEvent({
      id: "evt_frozen",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_dep_1",
          amount_received: 50000,
          currency: "eur",
          metadata: { depositId: deposit.depositId },
        },
      },
    });

    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } }),
    ).toMatchObject({ status: "PAID" });
    expect(await balanceOf(wallet.id)).toBe(50000);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).status).toBe(
      "FROZEN",
    );
  });

  it("review P1 — a declined card leaves the top-up open, and the same intent paid afterwards credits it once", async () => {
    const { wallet, cookie } = await makeCustomer("fail@x.com");
    const deposit = (await startDeposit(cookie, wallet.id, 30000)).json().deposit;
    const object = { id: "pi_dep_1", metadata: { depositId: deposit.depositId } };

    await handleStripeEvent({
      id: "evt_2",
      type: "payment_intent.payment_failed",
      data: { object: { ...object, last_payment_error: { code: "card_declined" } } },
    });

    // A decline is one refused try: the intent is alive and so is the deposit.
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } }),
    ).toMatchObject({ status: "PENDING" });
    expect(
      await prisma.paymentTransaction.findFirstOrThrow({
        where: { relatedType: "wallet_deposit", relatedId: deposit.depositId },
      }),
    ).toMatchObject({ status: "PENDING", failedAt: null });
    expect(await balanceOf(wallet.id)).toBe(0);

    const succeeded = {
      id: "evt_3",
      type: "payment_intent.succeeded",
      data: { object: { ...object, amount_received: 30000, currency: "eur" } },
    };
    await handleStripeEvent(succeeded);
    await handleStripeEvent({ ...succeeded, id: "evt_4" });

    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } }),
      "the card was charged and the wallet got nothing: the decline closed the top-up",
    ).toMatchObject({ status: "PAID" });
    expect(await balanceOf(wallet.id)).toBe(30000);
    expect(
      await prisma.walletLedgerEntry.count({
        where: { walletId: wallet.id, kind: "DEPOSIT", direction: "CREDIT" },
      }),
    ).toBe(1);
  });

  it("review P1 — an intent Stripe cancelled closes the top-up and never credits", async () => {
    const { wallet, cookie } = await makeCustomer("gone@x.com");
    const deposit = (await startDeposit(cookie, wallet.id, 30000)).json().deposit;

    await handleStripeEvent({
      id: "evt_5",
      type: "payment_intent.canceled",
      data: { object: { id: "pi_dep_1", metadata: { depositId: deposit.depositId } } },
    });

    const row = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } });
    expect(row.status).toBe("CANCELLED");
    expect(
      await prisma.paymentTransaction.findFirstOrThrow({
        where: { relatedType: "wallet_deposit", relatedId: deposit.depositId },
      }),
    ).toMatchObject({ status: "CANCELLED" });
    expect(await balanceOf(wallet.id)).toBe(0);
  });

  it("refuses a wrong-owner wallet (404), a frozen wallet (422) and a non-positive amount (400)", async () => {
    const { wallet, cookie } = await makeCustomer("owner@x.com");

    // Another customer's wallet → 404.
    const other = await makeCustomer("intruder@x.com");
    expect((await startDeposit(other.cookie, wallet.id, 10000)).statusCode).toBe(404);

    // A non-positive amount → 400 (schema).
    expect((await startDeposit(cookie, wallet.id, 0)).statusCode).toBe(400);

    // A frozen wallet → 422.
    await prisma.wallet.update({ where: { id: wallet.id }, data: { status: "FROZEN" } });
    expect((await startDeposit(cookie, wallet.id, 10000)).statusCode).toBe(422);
  });
});
