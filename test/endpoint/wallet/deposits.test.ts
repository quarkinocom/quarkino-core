import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../../src/lib/stripe/stripe.js", () => mockStripe);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedCurrency, setFeature, makeCustomer, provisionWallet } = await import("./_fixtures.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");

/**
 * Starting a wallet top-up (M30 T30.19, #588).
 *
 * ## 🔴 A 201 here is a promise of nothing
 *
 * This endpoint does not credit the wallet. It opens a PENDING deposit and a
 * payment transaction and hands back a client secret; the wallet moves only
 * when the provider confirms, by webhook, keyed `deposit:<id>`. So the single
 * most important assertion in this file is a NEGATIVE one: after a successful
 * 201, the balance is still zero (S1).
 *
 * A test that only checked the 201 would pass against an implementation that
 * credited immediately — which is the version of this endpoint that mints money
 * for an abandoned checkout, and the customer keeps it.
 *
 * The confirmation half — a confirmed payment credits exactly once, a
 * redelivered webhook does not double it, a failed payment never credits — is
 * held by `test/integration/wallet-deposit.test.ts`, which drives
 * `handleStripeEvent` directly. It is deliberately not restated here: this is
 * the endpoint's document, and the webhook is not this endpoint.
 *
 * ## Three refusals, three different status codes, and they are not interchangeable
 *
 * A wrong-owner wallet is 404 (never 403 — the id is opaque and confirming it
 * would hand a guesser a real one). A frozen wallet is 422: the wallet exists,
 * is yours, and cannot take money right now. A non-positive amount is 400. Each
 * scenario below asserts that NOTHING was opened, because a refusal that still
 * wrote a PENDING deposit leaves a customer a payment they cannot complete and
 * an operator a row that never resolves.
 */
describe("POST /me/wallets/{id}/deposits — start a top-up", () => {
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
    // 🔴 A DISTINCT intent per call. `PaymentTransaction.providerRef` is
    // `@unique`, so a mock returning one constant id makes the second deposit
    // in any test 500 on a constraint violation — which reads exactly like "you
    // cannot start two top-ups" and is purely an artefact of the double. A real
    // provider mints a new intent every time.
    let intent = 0;
    mockStripe.createPaymentIntent.mockImplementation(async () => {
      intent += 1;
      return {
        id: `pi_dep_${intent}`,
        clientSecret: `cs_dep_${intent}`,
        status: "requires_payment_method",
      };
    });
    await seedCurrency();
    await setFeature("wallet", true);
  });

  const start = (cookie: string, walletId: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/me/wallets/${walletId}/deposits`,
      headers: { cookie },
      payload,
    });

  const settled = async (walletId: string) =>
    (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;

  it("🔴 S1 — a top-up opens a PENDING deposit and credits nothing yet", async () => {
    const customer = await makeCustomer(app, "topup@example.com");
    const wallet = await provisionWallet(app, customer);

    const res = await start(customer.cookie, wallet.id, { amountMinor: 25_000 });
    expect(res.statusCode).toBe(201);
    const { deposit } = res.json() as {
      deposit: { depositId: string; status: string; amountMinor: number; clientSecret: string };
    };
    expect(deposit).toMatchObject({ status: "PENDING", amountMinor: 25_000 });
    expect(deposit.clientSecret).toBeTruthy();

    // Round-trip: the deposit row exists, PENDING, for this wallet and amount.
    await expectPersisted(
      "walletDeposit",
      { id: deposit.depositId },
      { walletId: wallet.id, amountMinor: 25_000, status: "PENDING" },
    );
    // 🔴 The assertion that matters: nothing has been credited.
    expect(await settled(wallet.id), "the top-up credited before it was paid").toBe(0);
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } })).toBe(0);
  });

  it("S2 — a second, different input: a different amount opens its own deposit", async () => {
    const customer = await makeCustomer(app, "second@example.com");
    const wallet = await provisionWallet(app, customer);

    await start(customer.cookie, wallet.id, { amountMinor: 1_000 });
    const res = await start(customer.cookie, wallet.id, { amountMinor: 90_000 });

    expect(res.statusCode).toBe(201);
    // Two separate intents — starting a top-up twice is not a conflict, because
    // a customer who abandoned the first one must be able to try again.
    expect(await prisma.walletDeposit.count({ where: { walletId: wallet.id } })).toBe(2);
    expect(await settled(wallet.id)).toBe(0);
  });

  it("🔴 S3 — another customer's wallet is a 404, and opens nothing", async () => {
    const owner = await makeCustomer(app, "owner-dep@example.com");
    const wallet = await provisionWallet(app, owner);
    const stranger = await makeCustomer(app, "stranger-dep@example.com");

    expectError(await start(stranger.cookie, wallet.id, { amountMinor: 5_000 }), 404);
    // 🔴 No deposit was opened against somebody else's wallet.
    expect(await prisma.walletDeposit.count()).toBe(0);
    expect(await settled(wallet.id)).toBe(0);
  });

  it("S4 — an unknown wallet id is the same 404", async () => {
    const customer = await makeCustomer(app, "unknown-dep@example.com");
    await provisionWallet(app, customer);
    expectError(await start(customer.cookie, "no-such-wallet", { amountMinor: 5_000 }), 404);
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("🔴 S5 — a frozen wallet is 422, not 404 — it exists and is yours", async () => {
    const customer = await makeCustomer(app, "frozen@example.com");
    const wallet = await provisionWallet(app, customer);
    await prisma.wallet.update({ where: { id: wallet.id }, data: { status: "FROZEN" } });

    const res = await start(customer.cookie, wallet.id, { amountMinor: 5_000 });
    // 422 and not 404: hiding a frozen wallet from its own owner would leave
    // them unable to tell "not mine" from "suspended".
    expectError(res, 422);
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("S6 — a non-positive amount is refused and opens nothing", async () => {
    const customer = await makeCustomer(app, "zero@example.com");
    const wallet = await provisionWallet(app, customer);

    for (const amountMinor of [0, -1]) {
      const res = await start(customer.cookie, wallet.id, { amountMinor });
      // Either the schema refuses it (400) or the service does (400) — what
      // must never happen is a deposit for nothing, or for a negative.
      expect([400, 422]).toContain(res.statusCode);
    }
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("S7 — a missing amount, a non-integer and a stray property are all 400", async () => {
    const customer = await makeCustomer(app, "badbody@example.com");
    const wallet = await provisionWallet(app, customer);

    // Neither an amount nor a product (M80 T80.5): the body is well-formed and
    // names nothing to buy, so it is the service that refuses it.
    expectError(await start(customer.cookie, wallet.id, {}), 400);
    expectValidationError(
      await start(customer.cookie, wallet.id, { amountMinor: "lots" }),
      "amountMinor",
    );
    expectValidationError(
      await start(customer.cookie, wallet.id, { amountMinor: 1_000, currencyCode: "USD" }),
    );
    // 🔴 The stray property matters: a customer who could name the currency
    // could open a deposit denominated differently from the wallet it credits.
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("S8 — no credentials and a garbage token are both 401", async () => {
    const customer = await makeCustomer(app, "auth-dep@example.com");
    const wallet = await provisionWallet(app, customer);

    expectError(
      await app.inject({
        method: "POST",
        url: `/me/wallets/${wallet.id}/deposits`,
        payload: { amountMinor: 1_000 },
      }),
      401,
    );
    expectError(await start("access_token=rubbish", wallet.id, { amountMinor: 1_000 }), 401);
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("S9 — the deposit session is private and must never be cached", async () => {
    const customer = await makeCustomer(app, "nocache-dep@example.com");
    const wallet = await provisionWallet(app, customer);
    const res = await start(customer.cookie, wallet.id, { amountMinor: 1_000 });
    // It carries a client secret. A shared cache holding this would hand one
    // customer's payment session to the next caller.
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.headers["cache-control"]).toContain("private");
  });

  it("🔴 S10 — with the wallet feature off, starting a top-up 404s and opens nothing", async () => {
    const customer = await makeCustomer(app, "gated-dep@example.com");
    const wallet = await provisionWallet(app, customer);
    await setFeature("wallet", false);

    expectError(await start(customer.cookie, wallet.id, { amountMinor: 1_000 }), 404);
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("🔴 S11 — a repeat with the same Idempotency-Key is given the first deposit, and opens no second payment", async () => {
    const customer = await makeCustomer(app, "repeat-dep@example.com");
    const wallet = await provisionWallet(app, customer);
    const startWithKey = () =>
      app.inject({
        method: "POST",
        url: `/me/wallets/${wallet.id}/deposits`,
        headers: {
          cookie: customer.cookie,
          "idempotency-key": "3c0f6a52-6f0c-4b7e-9a53-2f8f6f0f3c33",
        },
        payload: { amountMinor: 25_000 },
      });

    const first = await startWithKey();
    const again = await startWithKey();

    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.body).toBe(first.body);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(await prisma.walletDeposit.count()).toBe(1);
    expect(mockStripe.createPaymentIntent).toHaveBeenCalledTimes(1);
    // The replay carries the client secret too, so it is as uncacheable as the
    // first answer, and what is kept of it is not readable in the table.
    expect(again.headers["cache-control"]).toContain("no-store");
    const stored = await prisma.idempotencyRecord.findFirstOrThrow();
    expect(stored.sensitive).toBe(true);
    expect(stored.responseBody).not.toContain("cs_dep_");
  });
});
