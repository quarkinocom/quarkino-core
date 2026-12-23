import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * #132 — a write the desk repeats after a lost answer is applied once.
 *
 * Each group opts in to `Idempotency-Key` with the key optional: a client that
 * sends none is judged as before. The scenario is the same for each: one
 * request with a key, the same request again, and the row count that proves
 * the second did not run.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { giveSystemRole, asUser } = await import("../../helpers/actors.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { reserveProduct } = await import("../../../src/repositories/cart/reservation.repository.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");

let app: FastifyInstance;
let cookie: string;
let customerId: string;
let nextSlug = 0;

const KEY = (n: number) => `0b1f6a52-6f0c-4b7e-9a53-2f8f6f0f3c${String(10 + n)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  await bustCurrencyCache();
  await bustSaleRules();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.contentType.create({
    data: {
      key: "product",
      name: "Product",
      kind: "COLLECTION",
      config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
    },
  });
  const tc = await prisma.taxClass.create({
    data: { key: "standard", name: "Standard", isDefault: true },
  });
  const tz = await prisma.taxZone.create({
    data: { key: "world", name: "Everywhere", isDefault: true },
  });
  await prisma.taxRate.create({
    data: {
      taxClassId: tc.id,
      taxZoneId: tz.id,
      name: "VAT 22%",
      components: [{ key: "vat", label: "VAT", percent: 22 }],
      validFrom: new Date("2020-01-01T00:00:00.000Z"),
    },
  });
  await bustCurrencyCache();
  await bustSaleRules();
  const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  customerId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
});

async function makePiece(): Promise<string> {
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  const slug = `piece-${(nextSlug += 1)}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { price_cents: 120000, availability: "in_stock", reference: `REF-${slug}` },
    },
  });
  return entry.id;
}

const send = (
  method: "POST" | "PUT",
  url: string,
  payload: unknown,
  extra: Record<string, string> = {},
) => app.inject({ method, url, headers: { cookie, ...extra }, payload: payload as object });

describe("POST /admin/orders/drafts — #132: a retried open is applied once", () => {
  it("🔴 #132: the same key opens one draft, and the repeat is the first answer", async () => {
    const body = { userId: customerId, lines: [{ productEntryId: await makePiece() }] };
    const first = await send("POST", "/admin/orders/drafts", body, { "idempotency-key": KEY(1) });
    const again = await send("POST", "/admin/orders/drafts", body, { "idempotency-key": KEY(1) });

    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.json().order.id).toBe(first.json().order.id);
    expect(await prisma.order.count({ where: { userId: customerId } })).toBe(1);
  });

  it("without a key it is as before: each request opens a draft", async () => {
    const open = async () =>
      send("POST", "/admin/orders/drafts", {
        userId: customerId,
        lines: [{ productEntryId: await makePiece() }],
      });
    expect((await open()).statusCode).toBe(201);
    expect((await open()).statusCode).toBe(201);
  });
});

describe("POST /admin/orders/drafts/{id}/lines — #132: a retried line is added once", () => {
  it("🔴 #132: the same key adds one line", async () => {
    const draft = (
      await send("POST", "/admin/orders/drafts", {
        userId: customerId,
        lines: [{ productEntryId: await makePiece() }],
      })
    ).json().order;
    const version = String(
      (await prisma.order.findUniqueOrThrow({ where: { id: draft.id } })).version,
    );
    const body = { productEntryId: await makePiece() };
    const headers = { "idempotency-key": KEY(2), "if-match": version };

    const first = await send("POST", `/admin/orders/drafts/${draft.id}/lines`, body, headers);
    const again = await send("POST", `/admin/orders/drafts/${draft.id}/lines`, body, headers);

    expect(first.statusCode, first.body).toBe(201);
    expect(again.statusCode).toBe(first.statusCode);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(2);
  });
});

describe("POST /admin/reservations/{id}/extend — #132: a retried extension is applied once", () => {
  it("🔴 #132: the same key extends the hold once", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));
    const body = { hours: 24, reason: "Client is deciding." };
    const headers = { "idempotency-key": KEY(3) };

    const first = await send("POST", `/admin/reservations/${hold!.id}/extend`, body, headers);
    const again = await send("POST", `/admin/reservations/${hold!.id}/extend`, body, headers);

    expect([first.statusCode, again.statusCode]).toEqual([200, 200]);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    const row = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
    expect(row.extensionCount).toBe(1);
  });
});

describe("POST /admin/inventory/units/{id}/movements — #132: a retried adjustment is applied once", () => {
  it("the same key records the delivery once", async () => {
    const unit = await ensureImplicitUnit(await makePiece());
    const url = `/admin/inventory/units/${unit.id}/movements`;
    const body = { quantity: 5, reasonKey: "delivery" };
    const before = (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } }))
      .quantity;

    const first = await send("POST", url, body, { "idempotency-key": KEY(4) });
    const again = await send("POST", url, body, { "idempotency-key": KEY(4) });

    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).quantity).toBe(
      before + 5,
    );
  });
});

describe("POST /admin/wallets/{id}/adjust — #132: a retried adjustment is applied once", () => {
  async function wallet() {
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
    const owner = await asUser(app);
    const res = await send("POST", "/admin/wallets/", {
      ownerUserId: owner.id,
      currencyCode: "EUR",
      title: "Store credit",
      code: "w1",
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().wallet as { id: string };
  }
  const credit = { direction: "CREDIT", amountMinor: 5000, reason: "goodwill" };

  it("🔴 #132: the header alone credits once", async () => {
    const w = await wallet();
    const headers = { "idempotency-key": KEY(5) };
    const first = await send("POST", `/admin/wallets/${w.id}/adjust`, credit, headers);
    const again = await send("POST", `/admin/wallets/${w.id}/adjust`, credit, headers);

    expect([first.statusCode, again.statusCode]).toEqual([200, 200]);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: w.id } })).balanceMinor).toBe(
      5000,
    );
    expect(await prisma.walletLedgerEntry.count({ where: { walletId: w.id } })).toBe(1);
  });

  it("the body key and the header may both be sent when they are the same key", async () => {
    const w = await wallet();
    const res = await send(
      "POST",
      `/admin/wallets/${w.id}/adjust`,
      { ...credit, idempotencyKey: KEY(6) },
      { "idempotency-key": KEY(6) },
    );
    expect(res.statusCode, res.body).toBe(200);
  });

  it("🔴 #132: a body key that is not the header's is 422, and nothing is credited", async () => {
    const w = await wallet();
    const res = await send(
      "POST",
      `/admin/wallets/${w.id}/adjust`,
      { ...credit, idempotencyKey: KEY(7) },
      { "idempotency-key": KEY(8) },
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields.idempotencyKey).toMatch(/must be the same key/);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: w.id } })).balanceMinor).toBe(0);
  });

  it("the body key alone still works as it did", async () => {
    const w = await wallet();
    const body = { ...credit, idempotencyKey: "body-key-1" };
    await send("POST", `/admin/wallets/${w.id}/adjust`, body);
    await send("POST", `/admin/wallets/${w.id}/adjust`, body);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: w.id } })).balanceMinor).toBe(
      5000,
    );
  });
});

describe("If-Match on the desk — #172: what the description promises is what is answered", () => {
  it("🔴 #172: no header is 400 on a draft write and 422 on a convert; a stale one is 409 on both", async () => {
    const draft = (
      await send("POST", "/admin/orders/drafts", {
        userId: customerId,
        lines: [{ productEntryId: await makePiece() }],
      })
    ).json().order;
    const body = { productEntryId: await makePiece() };
    const keyOf = (res: { json: () => { error?: { key?: string } } }) => res.json().error?.key;

    const none = await send("POST", `/admin/orders/drafts/${draft.id}/lines`, body);
    expect([none.statusCode, keyOf(none)]).toEqual([400, "validation.failed"]);
    const stale = await send("POST", `/admin/orders/drafts/${draft.id}/lines`, body, {
      "if-match": "999",
    });
    expect([stale.statusCode, keyOf(stale)]).toEqual([409, "order_desk.version_stale"]);

    const convert = (extra: Record<string, string> = {}) =>
      send("POST", "/admin/reservations/any/convert", { orderId: draft.id }, extra);
    const noneConvert = await convert();
    expect([noneConvert.statusCode, keyOf(noneConvert)]).toEqual([
      422,
      "order_desk.version_required",
    ]);
    const staleConvert = await convert({ "if-match": "999" });
    expect([staleConvert.statusCode, keyOf(staleConvert)]).toEqual([
      409,
      "order_desk.version_stale",
    ]);
  });
});
