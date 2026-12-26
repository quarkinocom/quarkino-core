import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-163 — a refund the card gateway makes of a wallet top-up takes the credit
 * back. Before, `charge.refunded` for a deposit was logged and nothing else: the
 * money went back to the card and the credit stayed in the wallet.
 *
 * What is proved here, each over the ledger rather than the answer:
 *  - a whole refund debits the credit and closes the deposit REVERSED;
 *  - the same notice again debits nothing (Stripe repeats, with the running total);
 *  - a part takes back its share, and the rest when the total grows;
 *  - two notices of one charge arriving together take back the total once;
 *  - a credit already spent is not taken below zero: the wallet freezes, one
 *    operator message, however often the notice comes.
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

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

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

describe("charge.refunded of a wallet top-up — F-163", () => {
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
      id: "pi_ref_1",
      clientSecret: "cs_ref_1",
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

  /** A customer whose 50000 top-up was paid through Stripe and credited. */
  async function paidTopUp() {
    const user = await prisma.user.create({ data: { email: "refund@x.com" } });
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
      isDefault: true,
    });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const res = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie },
      payload: { amountMinor: 50000 },
    });
    const depositId = res.json().deposit.depositId as string;
    await handleStripeEvent({
      id: "evt_paid",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_ref_1",
          amount_received: 50000,
          currency: "eur",
          metadata: { depositId },
        },
      },
    });
    return { wallet, depositId };
  }

  /** What Stripe sends: the charge's refunded total so far, naming the intent. */
  const refunded = (id: string, amountRefunded: number) =>
    handleStripeEvent({
      id,
      type: "charge.refunded",
      data: {
        object: { payment_intent: "pi_ref_1", amount_refunded: amountRefunded, currency: "eur" },
      },
    });

  const balanceOf = async (walletId: string) =>
    (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;
  const reversals = (walletId: string) =>
    prisma.walletLedgerEntry.count({ where: { walletId, kindKey: "DEPOSIT_REVERSAL" } });
  const told = (key: string) =>
    mockNotify.notify.mock.calls.filter((call) => call[0] === key).length;

  it("🔴 F-163: a whole refund debits the credit and closes the deposit", async () => {
    const { wallet, depositId } = await paidTopUp();
    expect(await balanceOf(wallet.id)).toBe(50000);

    await refunded("evt_r1", 50000);

    expect(
      await balanceOf(wallet.id),
      "the card was refunded and the credit stayed: the customer keeps money the shop gave back",
    ).toBe(0);
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: depositId } }),
    ).toMatchObject({ status: "REVERSED", reversedMinor: 50000 });
    expect(told("wallet.top_up_reversed")).toBe(1);
  });

  it("🔴 F-163: the same notice again, and one for the same total, debit nothing more", async () => {
    const { wallet } = await paidTopUp();

    await refunded("evt_r1", 50000);
    await refunded("evt_r1_again", 50000);

    expect(await reversals(wallet.id)).toBe(1);
    expect(await balanceOf(wallet.id)).toBe(0);
    expect(told("wallet.top_up_reversed")).toBe(1);
  });

  it("🔴 F-163: a part takes back its share, the rest follows the growing total, a repeat takes nothing", async () => {
    const { wallet, depositId } = await paidTopUp();

    await refunded("evt_p1", 20000);
    expect(await balanceOf(wallet.id)).toBe(30000);
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: depositId } }),
      "a part refunded closed the deposit as if it were whole",
    ).toMatchObject({ status: "PAID", reversedMinor: 20000 });

    await refunded("evt_p1_again", 20000);
    expect(await balanceOf(wallet.id)).toBe(30000);

    await refunded("evt_p2", 50000);
    expect(await balanceOf(wallet.id)).toBe(0);
    expect(await reversals(wallet.id)).toBe(2);
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: depositId } }),
    ).toMatchObject({ status: "REVERSED", reversedMinor: 50000 });

    // A notice from before the larger one, arriving late, takes nothing back.
    await refunded("evt_p1_late", 20000);
    expect(await balanceOf(wallet.id)).toBe(0);
  });

  it("🔴 F-163: two notices of one charge arriving together take the total back once", async () => {
    const { wallet } = await paidTopUp();

    await Promise.all([
      refunded("evt_c1", 20000),
      refunded("evt_c2", 30000),
      refunded("evt_c3", 20000),
    ]);

    expect(
      await balanceOf(wallet.id),
      "concurrent notices each debited from the same starting point and took back more than the total",
    ).toBe(20000);
  });

  it("🔴 F-163: a credit already spent is not taken below zero: the wallet freezes and ops is told once", async () => {
    const { wallet, depositId } = await paidTopUp();
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "DEBIT",
      amountMinor: 40000,
      kind: "admin_adjust",
      reason: "spent",
    });

    await refunded("evt_s1", 50000);
    await refunded("evt_s1_again", 50000);

    expect(await balanceOf(wallet.id)).toBe(10000);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).status).toBe(
      "FROZEN",
    );
    expect(await reversals(wallet.id)).toBe(0);
    expect(told("wallet.top_up_refund_uncovered")).toBe(1);
    // 🔴 And it says so itself (#348): the deposit it froze over, once on record, by nobody.
    expect(await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).toMatchObject({
      frozenAt: expect.any(Date),
      frozenById: null,
      frozenDepositId: depositId,
    });
    expect(
      await prisma.auditLog.findMany({
        where: { action: "wallet.status_change", targetId: wallet.id },
        select: { actorId: true, metadata: true },
      }),
    ).toMatchObject([
      {
        actorId: null,
        metadata: { depositId, cause: "top_up_refund_uncovered", status: "FROZEN" },
      },
    ]);
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: depositId } }),
    ).toMatchObject({ status: "PAID", reversedMinor: 0 });
  });
});
