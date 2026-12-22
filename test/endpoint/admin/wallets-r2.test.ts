import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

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
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");

/** Round 2 of the wallet desk and the top-up products (F-533, F-534, F-535, F-536). */
let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.currency.create({ data: { code: "GBP", name: "Pound", symbol: "£", minorUnit: 2 } });
  await prisma.featureFlag.upsert({
    where: { key: "wallet" },
    update: { enabled: true },
    create: { key: "wallet", enabled: true },
  });
  await bustFeatureStatesCache();
  cookie = (await asAdmin(app)).cookie;
});

const call = (method: string, url: string, payload?: unknown) =>
  app.inject({
    method: method as "GET",
    url,
    headers: { cookie },
    ...(payload !== undefined ? { payload } : {}),
  } as never);

const create = (body: Record<string, unknown>) =>
  call("POST", "/admin/wallets/", { title: "Bonus", ...body });

describe("POST /admin/wallets/ — F-534: an existing owner and code is not a creation", () => {
  it("🔴 the same currency answers 200 with the wallet and no second creation audit; another currency is 409", async () => {
    const owner = await asUser(app);
    const first = await create({ ownerUserId: owner.id, currencyCode: "EUR", code: "bonus" });
    expect(first.statusCode).toBe(201);
    const id = first.json().wallet.id as string;

    const again = await create({ ownerUserId: owner.id, currencyCode: "EUR", code: "bonus" });
    expect([again.statusCode, again.body]).toEqual([200, again.body]);
    expect(again.json().wallet.id).toBe(id);
    expect(await prisma.auditLog.count({ where: { action: "wallet.create", targetId: id } })).toBe(
      1,
    );

    const other = await create({ ownerUserId: owner.id, currencyCode: "GBP", code: "bonus" });
    expect(expectError(other, 409, "CONFLICT").key).toBe("wallet.code_taken_other_currency");
    expect(
      (await prisma.wallet.findUniqueOrThrow({ where: { id } })).currencyCode,
      "the stored wallet changed currency",
    ).toBe("EUR");
    expect(await prisma.auditLog.count({ where: { action: "wallet.create", targetId: id } })).toBe(
      1,
    );
  });
});

describe("POST /admin/wallets/ — F-535: the owner must exist", () => {
  it("🔴 404s an owner that is nobody and creates nothing", async () => {
    const res = await create({ ownerUserId: "no-such-user", currencyCode: "EUR", code: "bonus" });
    expectError(res, 404, "NOT_FOUND");
    await expectRowCount("wallet", { code: "bonus" }, 0);
  });
});

describe("GET /admin/wallets/ — F-536: reading never creates wallets", () => {
  it("🔴 lists a customer's wallets without provisioning the default", async () => {
    const customer = await asUser(app);
    await expectRowCount("wallet", { ownerUserId: customer.id }, 0);

    const res = await call("GET", `/admin/wallets/?userId=${customer.id}`);

    expect(res.statusCode).toBe(200);
    expect(res.json().wallets).toEqual([]);
    await expectRowCount("wallet", { ownerUserId: customer.id }, 0);
  });
});

describe("POST /admin/wallet/top-up-products — F-533: both currencies must exist", () => {
  const BODY = { key: "coins_100", creditMinor: 10_000, priceMinor: 9_900, currencyCode: "EUR" };

  it("🔴 422s an unknown credit currency and an unknown price currency, naming the field", async () => {
    const credit = await call("POST", "/admin/wallet/top-up-products", {
      ...BODY,
      currencyCode: "XYZ",
    });
    expect(credit.statusCode).toBe(422);
    expect(Object.keys(credit.json().error.details.fields)).toEqual(["currencyCode"]);

    const price = await call("POST", "/admin/wallet/top-up-products", {
      ...BODY,
      priceCurrencyCode: "XYZ",
    });
    expect(price.statusCode).toBe(422);
    expect(Object.keys(price.json().error.details.fields)).toEqual(["priceCurrencyCode"]);
    expect(await prisma.walletTopUpProduct.count()).toBe(0);

    const ok = await call("POST", "/admin/wallet/top-up-products", BODY);
    expect([ok.statusCode, ok.body]).toEqual([201, ok.body]);
    const patched = await call("PATCH", "/admin/wallet/top-up-products/coins_100", {
      priceCurrencyCode: "XYZ",
    });
    expect(patched.statusCode).toBe(422);
  });
});
