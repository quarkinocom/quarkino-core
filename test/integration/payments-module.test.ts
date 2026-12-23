import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));
const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

/**
 * Every statement the process sends to Postgres, from before the app is
 * imported: what AC1 reads to say that booting without a shop touches none of
 * the shop's tables.
 */
const statements = vi.hoisted(() => [] as string[]);
const sent = pg.Client.prototype.query;
vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
  this: pg.Client,
  ...args: unknown[]
) {
  const [first] = args;
  const text = typeof first === "string" ? first : (first as { text?: string } | null)?.text;
  if (typeof text === "string") statements.push(text);
  return (sent as (...a: unknown[]) => unknown).apply(this, args);
} as typeof pg.Client.prototype.query);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdminWithCapability, asUser } = await import("../helpers/actors.js");
const { provisionAccount } = await import("../../src/services/auth/account-points.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");
const { armEnvSecrets, postSigned, sign, PAYMENT_SECRET } =
  await import("../endpoint/webhooks/_fixtures.js");

/** Every table a model under `prisma/schema/commerce/` is stored in. */
function commerceTables(): string[] {
  const dir = join(process.cwd(), "prisma/schema/commerce");
  return readdirSync(dir)
    .filter((file) => file.endsWith(".prisma"))
    .flatMap((file) =>
      [...readFileSync(join(dir, file), "utf8").matchAll(/^\s*@@map\("([a-z_]+)"\)/gm)].map(
        ([, table]) => table!,
      ),
    );
}

const touching = (tables: readonly string[], from = 0) =>
  tables.filter((table) => statements.slice(from).some((sql) => sql.includes(`"${table}"`)));

/**
 * Payments as a module of their own (M81 T81.7).
 *
 * An instance that is not a shop runs the kernel, the wallet and payments, and
 * nothing else: no content, no catalogue, no checkout, no order. A payment
 * method is configured there, a top-up is paid for there, and a gateway's
 * callback settles it there. Every other payment test in the suite runs with
 * every module on, where an import of commerce from payments would go
 * unnoticed.
 */
describe("an instance of the kernel, the wallet and payments", () => {
  let app: FastifyInstance;
  let bootStatements = 0;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments"] });
    await app.ready();
    bootStatements = statements.length;
  }, 60_000);
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    armEnvSecrets();
    let intent = 0;
    mockStripe.createPaymentIntent.mockImplementation(() => {
      intent += 1;
      return Promise.resolve({
        id: `pi_topup_${intent}`,
        clientSecret: `cs_topup_${intent}`,
        status: "requires_payment_method",
      });
    });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyConfigCache();
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
  });

  it("boots, and reads no table of the shop's to do it (AC1)", async () => {
    const tables = commerceTables();
    // The list is the schema's, and it is not empty by accident.
    expect(tables).toEqual(expect.arrayContaining(["orders", "order_lines", "carts"]));
    expect(tables).not.toContain("payment_transactions");
    expect(
      tables.filter((table) =>
        statements.slice(0, bootStatements).some((sql) => sql.includes(`"${table}"`)),
      ),
    ).toEqual([]);
    // The instrument sees such a read when there is one.
    const before = statements.length;
    await prisma.order.count();
    expect(touching(tables, before)).toEqual(["orders"]);
  });

  it("serves the payment methods to an admin who holds the permission (AC1)", async () => {
    const admin = await asAdminWithCapability(app, ["settings:manage"]);
    const created = await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie: admin.cookie },
      payload: { key: "bank", title: "Bank transfer", providerKey: "offline", isOffline: true },
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: "/admin/payments/methods",
      headers: { cookie: admin.cookie },
    });
    expect(listed.statusCode, listed.body.slice(0, 300)).toBe(200);
    const body = listed.json() as {
      methods: { key: string }[];
      providers: { key: string }[];
    };
    expect(body.methods.map((method) => method.key)).toEqual(["bank"]);
    // The gateways the core ships are this module's, with no shop to bring them.
    expect(body.providers.map((provider) => provider.key).sort()).toEqual([
      "aqayepardakht",
      "asanpardakht",
      "bitpay_ir",
      "irankish",
      "mellat",
      "nextpay",
      "offline",
      "parsian",
      "pasargad",
      "payping",
      "sadad",
      "saman",
      "stripe",
      "vandar",
      "zarinpal",
      "zibal",
    ]);

    // And not to one who does not.
    const other = await asAdminWithCapability(app, ["users:manage"]);
    const refused = await app.inject({
      method: "GET",
      url: "/admin/payments/methods",
      headers: { cookie: other.cookie },
    });
    expect(refused.statusCode).toBe(403);
  });

  it("registers its own routes and none of the shop's: no /checkout exists (AC1)", () => {
    const table = app.printRoutes({ commonPrefix: false });
    expect(table).toContain("payments/");
    expect(table).not.toContain("checkout");
    expect(table).not.toContain("orders");
    for (const [method, url] of [
      ["GET", "/admin/payments/methods"],
      ["POST", "/webhooks/payment/:providerKey"],
      // The payments module's since T81.8: a top-up paid through Stripe is
      // confirmed here, with no shop.
      ["POST", "/webhooks/stripe"],
      // And the transactions desk, which the shop registered while its only
      // guards were `orders.*`: `payments:review` works it here (T81.8).
      ["GET", "/admin/payments/transactions"],
      ["POST", "/admin/payments/transactions/:id/confirm"],
      ["POST", "/admin/payments/transactions/:id/reject"],
      ["POST", "/me/payments/"],
      ["GET", "/payments/return/:providerKey"],
    ] as const) {
      expect(app.hasRoute({ method, url }), `${method} ${url}`).toBe(true);
    }
    for (const [method, url] of [
      ["POST", "/checkout"],
      ["GET", "/checkout/payment-methods"],
      ["GET", "/checkout/return/:providerKey"],
      ["POST", "/checkout/:orderId/offline-payment"],
      ["GET", "/admin/orders"],
    ] as const) {
      expect(app.hasRoute({ method, url }), `${method} ${url}`).toBe(false);
    }
  });

  it("pays for a top-up of a free amount without a shop, and credits it when the gateway confirms", async () => {
    const user = await asUser(app);
    await provisionAccount({ userId: user.id });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });

    const started = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: user.cookie },
      payload: { amountMinor: 1_500 },
    });
    // `wallet.topUp.payment` is answered here: with the wallet alone this is a
    // 422 that says nobody takes a payment (`wallet-module.test.ts`).
    expect(started.statusCode, started.body.slice(0, 300)).toBe(201);
    expect(started.json()).toMatchObject({
      deposit: {
        status: "PENDING",
        amountMinor: 1_500,
        currencyCode: "EUR",
        clientSecret: "cs_topup_1",
      },
    });
    const transaction = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedType: "wallet_deposit" },
    });
    expect(transaction).toMatchObject({ status: "PENDING", providerRef: "pi_topup_1" });
    // Starting a payment credits nothing.
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balanceMinor).toBe(
      0,
    );

    const raw = JSON.stringify({
      providerRef: "pi_topup_1",
      status: "confirmed",
      // What the gateway took: the settlement compares it (M81 T81.8).
      amountMinor: 1_500,
      currencyCode: "EUR",
    });
    const confirmed = await postSigned(
      app,
      "/webhooks/payment/stripe",
      raw,
      sign(raw, PAYMENT_SECRET),
    );
    expect(confirmed.statusCode, confirmed.body.slice(0, 300)).toBe(202);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balanceMinor).toBe(
      1_500,
    );
    // A redelivery credits nothing more.
    await postSigned(app, "/webhooks/payment/stripe", raw, sign(raw, PAYMENT_SECRET));
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balanceMinor).toBe(
      1_500,
    );
  });
});

describe("an instance that ran payments as a part of commerce (AC2, AC6)", () => {
  const CONTEXT = { siteName: "Quarkino Demo", baseCurrency: "EUR", defaultLocale: "en" };
  // What such an instance wrote in `QUARKINO_MODULES`, before `payments` was an id.
  const AS_WRITTEN = ["content", "commerce"];

  beforeEach(async () => resetDatabase());

  it("composes the wallet and payments with the shop that brings them (AC2)", async () => {
    const { selectModules } = await import("../../src/modules/selection.js");
    const selection = selectModules(AS_WRITTEN);
    expect(selection.ids).toEqual(["content", "wallet", "payments", "commerce"]);
    expect(selection.implied).toEqual(["wallet", "payments"]);
  });

  it("keeps its setting, its methods and its transactions through the sync that moves them (AC6)", async () => {
    const { syncReferenceData } = await import("../../src/data/reference/sync.js");
    const first = await syncReferenceData(prisma, { modules: AS_WRITTEN, context: CONTEXT });
    expect(first.failed).toEqual([]);

    // The previous release recorded the default provider under commerce's
    // definition. Put the ledger back the way that release left it. (The
    // re-check's window, #174, is a setting that release did not have.)
    const moved = await prisma.referenceDataLedger.updateMany({
      where: { definition: "payments.settings", rowKey: "payments_default_provider" },
      data: { definition: "commerce.settings", owner: "commerce" },
    });
    expect(moved.count).toBe(1);

    // And the operator made it theirs: another default provider, a method with
    // credentials, a payment in flight.
    await prisma.setting.update({
      where: { key: "payments_default_provider" },
      data: { value: "zarinpal" },
    });
    const { createPaymentMethodAdmin, decryptMethodCredentials } =
      await import("../../src/services/payments/payment-method.service.js");
    await createPaymentMethodAdmin({
      key: "zp",
      title: "ZarinPal",
      providerKey: "zarinpal",
      credentials: { merchantId: "merchant-as-configured" },
    });
    const pending = await prisma.paymentTransaction.create({
      data: {
        providerKey: "zarinpal",
        direction: "IN",
        amountMinor: 4_200,
        currencyCode: "EUR",
        relatedType: "wallet_deposit",
        relatedId: "deposit-in-flight",
        providerRef: "A-in-flight",
      },
    });

    const upgraded = await syncReferenceData(prisma, { modules: AS_WRITTEN, context: CONTEXT });
    expect(upgraded.failed).toEqual([]);
    const settings = upgraded.definitions.find((d) => d.definition === "payments.settings")!;
    expect(settings.owner).toBe("payments");
    // Found, not created, and the operator's value is not put back.
    expect(settings.created).toEqual([]);
    expect(settings.customised).toEqual(["payments_default_provider"]);

    expect(
      (await prisma.setting.findUniqueOrThrow({ where: { key: "payments_default_provider" } }))
        .value,
    ).toBe("zarinpal");
    const method = await prisma.paymentMethod.findUniqueOrThrow({ where: { key: "zp" } });
    expect(decryptMethodCredentials(method)).toEqual({
      merchantId: "merchant-as-configured",
    });
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: pending.id } }),
    ).toMatchObject({ status: "PENDING", providerRef: "A-in-flight", amountMinor: 4_200 });
  });
});
