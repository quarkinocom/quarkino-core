import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { defineModule } = await import("../../../src/modules/define.js");
const { defineReceiptProvider } = await import("../../../src/modules/wallet/public/index.js");

/**
 * What a wallet top-up is sold as, managed in the panel (M80 T80.5).
 *
 * ## 🔴 A product on sale is a promise that a purchase can be verified
 *
 * A product names the receipt provider that verifies a purchase of it. Switched
 * on with no such provider composed, it would send a buyer to a store to pay
 * for credit no confirm could ever grant. So the refusals that matter here are
 * the ones about `enabled`: on create (S3), on a later switch-on (PATCH S3),
 * and on a change of provider under a product already on sale (PATCH S4).
 *
 * The store is a probe module's receipt provider, which is how a project
 * connects one.
 */

const probeStore = defineModule({
  id: "probe_store",
  label: "Probe store",
  description: "A module that connects a store whose receipts it can verify.",
  dependsOn: ["wallet"],
  contributes: {
    strategies: [
      defineReceiptProvider({
        key: "probe_store",
        label: "The probe's store",
        verifyReceipt: () => Promise.resolve({ state: "unknown" }),
      }),
    ],
  },
});

let app: FastifyInstance;
let admin: Awaited<ReturnType<typeof asAdmin>>;

beforeAll(async () => {
  app = await buildApp({ modules: ["content", "wallet", "commerce", "engagement", probeStore] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("wallet", true);
  // A product's currencies are the instance's own (F-533).
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  admin = await asAdmin(app);
});

const call = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  payload?: Record<string, unknown>,
  cookie: string | undefined = admin.cookie,
) =>
  app.inject({
    method,
    url: `/admin/wallet/top-up-products${url}`,
    headers: cookie ? { cookie } : {},
    ...(payload ? { payload } : {}),
  });

const BODY = {
  key: "coins_100",
  creditMinor: 10_000,
  priceMinor: 9_900,
  currencyCode: "EUR",
  providerKey: "probe_store",
  providerProductId: "sku.coins.100",
};
const create = (over: Record<string, unknown> = {}) => call("POST", "/", { ...BODY, ...over });

describe("POST /admin/wallet/top-up-products — create a product", () => {
  it("S1 201 round-trip — the product exists, switched off, and the trail says what it is worth", async () => {
    const res = await create();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(res.json()).toMatchObject({
      ...BODY,
      sortOrder: 0,
      enabled: false,
      providerAvailable: true,
    });
    const row = await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "coins_100" } });
    expect(row).toMatchObject({ creditMinor: 10_000, priceMinor: 9_900, enabled: false });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "wallet_top_up_product.create" },
    });
    expect(audit).toMatchObject({ targetId: "coins_100", actorId: admin.id });
    expect(audit.metadata).toMatchObject({ creditMinor: 10_000, priceMinor: 9_900 });
  });

  it("S2 — created switched on where its store is connected", async () => {
    const res = await create({ enabled: true, sortOrder: 3 });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ enabled: true, sortOrder: 3 });
  });

  it("🔴 S3 — switched on with a provider nobody declares, or the wallet's own empty one, is 422 and writes nothing", async () => {
    for (const providerKey of ["gone_store", "none"]) {
      const envelope = expectError(await create({ enabled: true, providerKey }), 422);
      expect(envelope.key).toBe("wallet.receipt_provider_unavailable");
    }
    expect(await prisma.walletTopUpProduct.count()).toBe(0);
    // Switched off it may be kept: an operator prepares a product before its store is connected.
    const kept = await create({ providerKey: "gone_store" });
    expect(kept.statusCode).toBe(201);
    expect(kept.json()).toMatchObject({ enabled: false, providerAvailable: false });
  });

  it("S4 — a key that exists is 409, and the first product is unchanged", async () => {
    await create();
    expectError(await create({ creditMinor: 1 }), 409);
    expect(
      (await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "coins_100" } }))
        .creditMinor,
    ).toBe(10_000);
  });

  it("S5 — a bad body is 400: a missing field, a zero credit, a lower-case currency, a stray property", async () => {
    expectValidationError(
      await call("POST", "/", { ...BODY, creditMinor: undefined }),
      "creditMinor",
    );
    expectValidationError(await create({ creditMinor: 0 }), "creditMinor");
    expectValidationError(await create({ priceMinor: -5 }), "priceMinor");
    expectValidationError(await create({ currencyCode: "eur" }), "currencyCode");
    expectValidationError(await create({ key: "Not A Key" }), "key");
    expectValidationError(await create({ bonus: 5 }));
    expect(await prisma.walletTopUpProduct.count()).toBe(0);
  });

  it("🔴 S6 — nobody without the permission creates one: 401, 403 for a customer, 403 without the grant", async () => {
    expectError(await call("POST", "/", BODY, ""), 401);
    expectError(await call("POST", "/", BODY, (await asUser(app)).cookie), 403);
    const without = await asAdminWithout(app, "settings:manage");
    expectError(await call("POST", "/", BODY, without.cookie), 403);
    expect(await prisma.walletTopUpProduct.count()).toBe(0);
  });

  it("S7 — with the wallet feature off the route is 404", async () => {
    await setFeature("wallet", false);
    expectError(await create(), 404);
  });
});

describe("GET /admin/wallet/top-up-products — list", () => {
  it("S1 — lists every product, on sale or not, in the operator's order, paged", async () => {
    await create({ sortOrder: 2 });
    await create({ key: "coins_10", sortOrder: 1, providerProductId: "sku.coins.10" });
    await create({ key: "orphan", sortOrder: 3, providerKey: "gone_store" });

    const res = await call("GET", "/");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      products: { key: string; providerAvailable: boolean }[];
      total: number;
    };
    expect(body.total).toBe(3);
    expect(body.products.map((row) => row.key)).toEqual(["coins_10", "coins_100", "orphan"]);
    expect(body.products[2]?.providerAvailable).toBe(false);

    const paged = await call("GET", "/?pageSize=1&page=2&sort=-priceMinor");
    expect(paged.statusCode).toBe(200);
    expect(paged.json()).toMatchObject({ total: 3, page: 2, pageSize: 1 });
  });

  it("S4 — names the stores a product may be sold at, and which are connected (#222)", async () => {
    const { receiptProviders } = (await call("GET", "/")).json() as {
      receiptProviders: { key: string; label: string; ready: boolean }[];
    };
    expect(receiptProviders).toContainEqual({
      key: "probe_store",
      label: "The probe's store",
      ready: true,
    });
    // It ships with the core and nobody connected it here.
    expect(receiptProviders).toContainEqual({
      key: "cafebazaar",
      label: "Cafe Bazaar",
      ready: false,
    });
    // The wallet's own empty provider is no store.
    expect(receiptProviders.map((one) => one.key)).not.toContain("none");
  });

  it("S2 — an unknown sort or a stray query is 400", async () => {
    expectError(await call("GET", "/?sort=creditMinor"), 400);
    expectError(await call("GET", "/?enabled=true"), 400);
  });

  it("S3 — 401 without a session, 403 without the grant", async () => {
    expectError(await call("GET", "/", undefined, ""), 401);
    const without = await asAdminWithout(app, "settings:manage");
    expectError(await call("GET", "/", undefined, without.cookie), 403);
  });
});

describe("GET /admin/wallet/top-up-products/{key} — read one", () => {
  it("S1 — answers the product", async () => {
    await create();
    const res = await call("GET", "/coins_100");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ...BODY, enabled: false });
  });

  it("S2 — an unknown key is 404, a malformed one 400", async () => {
    expect(expectError(await call("GET", "/no_such"), 404).key).toBe(
      "wallet.top_up_product_not_found",
    );
    expectError(await call("GET", "/Not%20A%20Key"), 400);
  });

  it("S3 — 401 without a session, 403 without the grant", async () => {
    await create();
    expectError(await call("GET", "/coins_100", undefined, ""), 401);
    const without = await asAdminWithout(app, "settings:manage");
    expectError(await call("GET", "/coins_100", undefined, without.cookie), 403);
  });
});

describe("PATCH /admin/wallet/top-up-products/{key} — change one", () => {
  it("S1 200 round-trip — a new credit and price are stored and on the trail", async () => {
    await create();
    const res = await call("PATCH", "/coins_100", { creditMinor: 12_000, priceMinor: 9_500 });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({ creditMinor: 12_000, priceMinor: 9_500 });
    const row = await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "coins_100" } });
    expect(row).toMatchObject({ creditMinor: 12_000, priceMinor: 9_500 });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "wallet_top_up_product.update" },
    });
    expect(audit.metadata).toMatchObject({
      changed: ["creditMinor", "priceMinor"],
      creditMinor: 12_000,
    });
  });

  it("S2 — switched on and off again where its store is connected", async () => {
    await create();
    expect((await call("PATCH", "/coins_100", { enabled: true })).json().enabled).toBe(true);
    expect((await call("PATCH", "/coins_100", { enabled: false })).json().enabled).toBe(false);
  });

  it("🔴 S3 — switching on a product whose store nobody connects is 422, and it stays off", async () => {
    await create({ providerKey: "gone_store" });
    expectError(await call("PATCH", "/coins_100", { enabled: true }), 422);
    expect(
      (await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "coins_100" } })).enabled,
    ).toBe(false);
  });

  it("🔴 S4 — a product on sale cannot be moved to a provider nobody declares", async () => {
    await create({ enabled: true });
    expectError(await call("PATCH", "/coins_100", { providerKey: "gone_store" }), 422);
    const row = await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "coins_100" } });
    expect(row).toMatchObject({ providerKey: "probe_store", enabled: true });
    // Switched off in the same request, the move is allowed.
    const moved = await call("PATCH", "/coins_100", { providerKey: "gone_store", enabled: false });
    expect(moved.statusCode).toBe(200);
  });

  it("S5 — the key and the currency do not change, and an empty body is 400", async () => {
    await create();
    expectValidationError(await call("PATCH", "/coins_100", { key: "renamed" }));
    expectValidationError(await call("PATCH", "/coins_100", { currencyCode: "USD" }));
    expectValidationError(await call("PATCH", "/coins_100", {}));
    expectValidationError(await call("PATCH", "/coins_100", { creditMinor: 0 }), "creditMinor");
  });

  it("S6 — an unknown key is 404", async () => {
    expectError(await call("PATCH", "/no_such", { enabled: false }), 404);
  });

  it("S7 — 401 without a session, 403 without the grant, and nothing changes", async () => {
    await create();
    expectError(await call("PATCH", "/coins_100", { creditMinor: 1 }, ""), 401);
    const without = await asAdminWithout(app, "settings:manage");
    expectError(await call("PATCH", "/coins_100", { creditMinor: 1 }, without.cookie), 403);
    expect(
      (await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "coins_100" } }))
        .creditMinor,
    ).toBe(10_000);
  });
});

describe("the panel's navigation", () => {
  const nav = (cookie: string) =>
    app.inject({ method: "GET", url: "/admin/navigation", headers: { cookie } });

  it("offers the products to a role holding their grant, and not to one without", async () => {
    const holder = await asAdmin(app, ["settings:manage"]);
    const other = await asAdmin(app, ["users:manage"]);

    expect((await nav(holder.cookie)).body).toContain("commerce.wallet_top_up_products");
    // Reading wallets is not pricing them: the wallets item is there, this one is not.
    const without = (await nav(other.cookie)).body;
    expect(without).toContain("commerce.wallets");
    expect(without).not.toContain("commerce.wallet_top_up_products");
  });

  it("does not offer a page the API answers 404 for while the feature is off", async () => {
    await setFeature("wallet", false);
    expect((await nav(admin.cookie)).body).not.toContain("commerce.wallet_top_up_products");
  });
});
