import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));

const notify = vi.hoisted(() => vi.fn());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedCurrency, setFeature, makeCustomer, provisionWallet } = await import("./_fixtures.js");

/**
 * A top-up of a free amount on an instance where nobody set a payment method up.
 *
 * The gateway's client is the REAL one, with no key: a double that answers
 * would prove nothing about the instance this happened on. It answered 500 once,
 * and then a refusal in the gateway's words that left the deposit and its
 * attempt open for money nobody could ever send.
 */
describe("POST /me/wallets/{id}/deposits — no payment method is configured", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await app.close();
  });
  beforeEach(async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STRIPE_PUBLISHABLE_KEY", "");
    vi.stubGlobal("fetch", noGateway);
    noGateway.mockClear();
    notify.mockReset();
    await resetDatabase();
    await seedCurrency();
    await setFeature("wallet", true);
  });

  const noGateway = vi.fn(() => Promise.reject(new Error("a gateway was called")));

  async function start(payload: Record<string, unknown> = {}) {
    const customer = await makeCustomer(app, "topup@example.com");
    const wallet = await provisionWallet(app, customer);
    return app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: customer.cookie },
      payload: { amountMinor: 25_000, ...payload },
    });
  }
  const refusal = (res: { json: () => unknown }) =>
    (res.json() as { error: { key: string; details?: { fields?: object } } }).error;

  async function nothingWaits() {
    const deposits = await prisma.walletDeposit.findMany();
    expect(deposits.map((row) => row.status)).toEqual(["FAILED"]);
    const attempts = await prisma.paymentTransaction.findMany();
    expect(attempts.map((row) => row.status)).toEqual(["FAILED"]);
    // The answer said it: nobody is written to about a payment they never made.
    expect(notify).not.toHaveBeenCalled();
    expect(noGateway).not.toHaveBeenCalled();
  }

  it("🔴 S12 — 422 `wallet.deposit_amount_unavailable`, and nothing is left waiting", async () => {
    const res = await start();
    expect(res.statusCode, res.body).toBe(422);
    expect(refusal(res).key).toBe("wallet.deposit_amount_unavailable");
    expect(Object.keys(refusal(res).details?.fields ?? {})).toEqual(["amountMinor"]);
    await nothingWaits();
  });

  it("S12 — the same where only the key the browser needs is missing: no payment is begun", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    const res = await start();
    expect(res.statusCode, res.body).toBe(422);
    await nothingWaits();
  });

  it("S13 — 422 `payments.method_required` where a method could take it: the client names one", async () => {
    await prisma.paymentMethod.create({
      data: {
        key: "transfer",
        title: "Bank transfer",
        providerKey: "offline",
        isOffline: true,
        enabled: true,
      },
    });
    const res = await start();
    expect(res.statusCode, res.body).toBe(422);
    expect(refusal(res).key).toBe("payments.method_required");
    expect(Object.keys(refusal(res).details?.fields ?? {})).toEqual(["methodKey"]);
    await nothingWaits();
  });

  it("S14 — a gateway chosen by name that was never set up is refused, and its deposit is closed", async () => {
    await prisma.paymentMethod.create({
      data: { key: "card", title: "Card", providerKey: "stripe", enabled: true },
    });
    const res = await start({ methodKey: "card" });
    expect(res.statusCode, res.body).toBe(422);
    expect(refusal(res).key).toBe("payments.method_unavailable");
    await nothingWaits();
  });
});
