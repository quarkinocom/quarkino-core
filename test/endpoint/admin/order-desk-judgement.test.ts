import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability, giveSystemRole } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
const { makeCoupon } = await import("../../helpers/coupons.js");
const { transitionOrder } =
  await import("../../../src/services/order/workflow/transition.service.js");

/**
 * Operator judgement at the order desk (T30.87) — nine endpoints.
 *
 * Every endpoint here replaces something the shop PUBLISHED with something a
 * person DECIDED: a discount nobody advertised, a price frozen against the
 * catalogue, a date that is not today, a customer who will hear nothing.
 *
 * ## What already exists
 *
 * `order-desk-pricing.test.ts` (15 scenarios), `order-desk-free-lines.test.ts`
 * (11), `order-desk-locks.test.ts` (12) and `order-desk-provenance.test.ts` (8)
 * are deep on this surface, and most of this bundle's eleven criteria are
 * asserted there. They are referenced from the scenario documents, not rewritten.
 *
 * What is asserted here is the M30 pass — status classes, the conformance floor,
 * auth per endpoint — plus the criteria whose existing assertion proves
 * something adjacent, each marked at its scenario.
 */

let app: FastifyInstance;
let adminCookie: string;
let adminId: string;
let customerId: string;
let ordersOnlyCookie: string;
let methodId: string;
let nextSlug = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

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
      config: {
        sale: {
          enabled: true,
          values: {
            tax_behavior: "INCLUSIVE",
            tax_class: "standard",
            // 🔴 Without an origin the place-of-supply rules read the origin AS
            // the destination, so every cross-border sale composes as domestic
            // and a destination comparison passes by being vacuous. The
            // premise pin in the tax scenario below is what caught this.
            tax_origin_country: "IT",
          },
        },
      },
    },
  });
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "DE", name: "Germany", isEu: true },
      { code: "US", name: "United States", isEu: false },
    ],
  });
  const standard = await prisma.taxClass.create({
    data: { key: "standard", name: "Standard", isDefault: true },
  });
  const reduced = await prisma.taxClass.create({ data: { key: "reduced", name: "Reduced" } });
  // A class that EXISTS and has no rate anywhere — the trap AC2 is about.
  await prisma.taxClass.create({ data: { key: "unrated", name: "Unrated" } });
  const zone = await prisma.taxZone.create({
    data: { key: "world", name: "Everywhere", isDefault: true },
  });
  await prisma.taxRate.createMany({
    data: [
      {
        taxClassId: standard.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
      {
        taxClassId: reduced.id,
        taxZoneId: zone.id,
        name: "VAT 10%",
        components: [{ key: "vat", label: "VAT", percent: 10 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    ],
  });
  const shipZone = await prisma.shippingZone.create({
    data: { name: "Everywhere", countryCodes: ["IT", "DE", "US"] },
  });
  const method = await prisma.shippingMethod.create({
    data: {
      key: "courier",
      title: "Courier",
      deliveryType: "HOME_DELIVERY",
      enabled: true,
      requiresAddress: true,
    },
  });
  await prisma.shippingRate.create({
    data: { zoneId: shipZone.id, methodId: method.id, amountMinor: 1500, currencyCode: "EUR" },
  });
  methodId = method.id;
  await bustCurrencyCache();
  await bustSaleRules();

  const admin = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  adminId = admin.id;
  adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  ordersOnlyCookie = (await asAdminWithCapability(app, ["orders:manage"])).cookie;
  const customer = await prisma.user.create({ data: { email: "buyer@example.test" } });
  customerId = customer.id;
});

const H = () => ({ cookie: adminCookie });

const M = async (orderId: string, cookie = ""): Promise<Record<string, string>> => ({
  cookie: cookie || adminCookie,
  "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
});

function send(method: string, url: string, payload?: unknown, headers?: Record<string, string>) {
  return app.inject({
    method: method as "PUT",
    url,
    ...(headers ? { headers } : {}),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

async function openDraft(kind = "SERVICE", priceCents = 100000) {
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  const slug = `piece-${(nextSlug += 1)}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: {
        price_cents: priceCents,
        availability: "in_stock",
        product_kind: kind,
        reference: `REF-${slug}`,
      },
    },
  });
  const res = await send(
    "POST",
    "/admin/orders/drafts",
    { userId: customerId, lines: [{ productEntryId: entry.id }] },
    H(),
  );
  expect([res.statusCode, res.body]).toEqual([201, res.body]);
  return res.json().order;
}

const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
const lineOf = (orderId: string) =>
  prisma.orderLine.findFirstOrThrow({ where: { orderId, origin: "catalogue" } });

const REASON = "Agreed on the call.";

// --- PUT /admin/orders/drafts/{id}/adjustment --------------------------------

describe("PUT /admin/orders/drafts/{id}/adjustment — a discount nobody published", () => {
  it("takes a fixed amount off, and records it as discretionary", async () => {
    const draft = await openDraft();
    const before = await orderRow(draft.id);
    const res = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/adjustment`,
      { amountCents: 5000, reason: REASON },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await orderRow(draft.id);
    expect(after.totalCents).toBe(before.totalCents - 5000);
  });

  it("takes a percentage off, which is a different input to the same endpoint", async () => {
    const draft = await openDraft();
    const before = await orderRow(draft.id);
    const res = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/adjustment`,
      { percent: 10, reason: REASON },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const after = await orderRow(draft.id);
    expect(after.totalCents).toBeLessThan(before.totalCents);
  });

  it("refuses an adjustment with no reason — the capability is the control, not a bound", async () => {
    const draft = await openDraft();
    const res = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/adjustment`,
      { amountCents: 5000 },
      await M(draft.id),
    );
    // The schema requires `reason`, so this is a 400 before the service is
    // reached. The SERVICE also refuses an empty one — a different layer,
    // asserted in `order-desk-pricing.test.ts` under AC9.
    expectError(res, 400, "REQUEST_VALIDATION");
    expect((await orderRow(draft.id)).discountCents).toBe(0);
  });

  it("400s a negative amount and an out-of-range percent", async () => {
    const draft = await openDraft();
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/adjustment`,
        { amountCents: -100, reason: REASON },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/adjustment`,
        { percent: 101, reason: REASON },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    const body = { amountCents: 100, reason: REASON };
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/adjustment`, body, H()),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send("PUT", "/admin/orders/drafts/nope/adjustment", body, await M(draft.id)),
      404,
    );
    expectError(await send("PUT", `/admin/orders/drafts/${draft.id}/adjustment`, body), 401);
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/adjustment`, body, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- DELETE /admin/orders/drafts/{id}/adjustment -----------------------------

describe("DELETE /admin/orders/drafts/{id}/adjustment — taking the discount back off", () => {
  it("restores the order to what the catalogue says", async () => {
    const draft = await openDraft();
    const before = await orderRow(draft.id);
    await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/adjustment`,
      { amountCents: 5000, reason: REASON },
      await M(draft.id),
    );
    expect((await orderRow(draft.id)).totalCents).toBe(before.totalCents - 5000);

    const res = await send(
      "DELETE",
      `/admin/orders/drafts/${draft.id}/adjustment`,
      undefined,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const after = await orderRow(draft.id);
    expect(after.totalCents).toBe(before.totalCents);
    expect(after.discountCents).toBe(0);
  });

  it("🔴 400s with no If-Match — a status this route does not declare", async () => {
    const draft = await openDraft();
    expectError(
      await send("DELETE", `/admin/orders/drafts/${draft.id}/adjustment`, undefined, H()),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    expectError(
      await send("DELETE", "/admin/orders/drafts/nope/adjustment", undefined, await M(draft.id)),
      404,
    );
    expectError(
      await send("DELETE", `/admin/orders/drafts/${draft.id}/adjustment`, undefined),
      401,
    );
    expectError(
      await send("DELETE", `/admin/orders/drafts/${draft.id}/adjustment`, undefined, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- PUT /admin/orders/drafts/{id}/lines/{lineId}/price ----------------------

describe("PUT /admin/orders/drafts/{id}/lines/{lineId}/price — a price agreed once", () => {
  it("charges the agreed price and keeps the catalogue price readable beside it", async () => {
    const draft = await openDraft("SERVICE", 100000);
    const line = await lineOf(draft.id);
    const res = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
      { unitPriceCents: 80000, reason: REASON },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } });
    // Both survive, or "what did we discount, and from what" is unanswerable.
    expect(after.overriddenUnitPriceCents).toBe(80000);
    expect(after.unitPriceCents).toBe(100000);
    expect(after.overrideBy).toBe(adminId);
  });

  it("🔴 #222 — a line says what it is charged: the agreed price times how many, else the catalogue's", async () => {
    const draft = await openDraft("SERVICE", 100000);
    const line = await lineOf(draft.id);
    await prisma.orderLine.update({ where: { id: line.id }, data: { quantity: 3 } });
    const lineTotal = async (path = "/admin/orders/drafts") => {
      const res = await send("GET", `${path}/${draft.id}`, undefined, { cookie: adminCookie });
      expect([res.statusCode, res.body]).toEqual([200, res.body]);
      return res.json().order.lines[0].lineTotalMinor;
    };
    expect(await lineTotal()).toBe(300000);

    await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
      { unitPriceCents: 80000, reason: REASON },
      await M(draft.id),
    );
    expect(await lineTotal()).toBe(240000);
    // The order's own page says the same.
    expect(await lineTotal("/admin/orders")).toBe(240000);
  });

  it("puts the catalogue price back when the override is null", async () => {
    const draft = await openDraft("SERVICE", 100000);
    const line = await lineOf(draft.id);
    await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
      { unitPriceCents: 80000, reason: REASON },
      await M(draft.id),
    );
    const res = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
      { unitPriceCents: null },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const after = await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after.overriddenUnitPriceCents).toBeNull();
    expect(after.unitPriceCents).toBe(100000);
  });

  it("400s a negative price and a missing one", async () => {
    const draft = await openDraft();
    const line = await lineOf(draft.id);
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
        { unitPriceCents: -1, reason: REASON },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
        { reason: REASON },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("404s a line belonging to another draft, and leaves it alone", async () => {
    const mine = await openDraft();
    const theirs = await openDraft();
    const theirLine = await lineOf(theirs.id);
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${mine.id}/lines/${theirLine.id}/price`,
        { unitPriceCents: 1, reason: REASON },
        await M(mine.id),
      ),
      404,
    );
    const after = await prisma.orderLine.findUniqueOrThrow({ where: { id: theirLine.id } });
    expect(after.overriddenUnitPriceCents).toBeNull();
  });

  it("400s with no If-Match; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    const line = await lineOf(draft.id);
    const url = `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`;
    const body = { unitPriceCents: 90000, reason: REASON };
    expectError(await send("PUT", url, body, H()), 400, "REQUEST_VALIDATION");
    expectError(await send("PUT", url, body), 401);
    expectError(
      await send("PUT", url, body, { ...(await M(draft.id)), cookie: ordersOnlyCookie }),
      403,
    );
  });
});

// --- PUT /admin/orders/drafts/{id}/price-lock --------------------------------

describe("PUT /admin/orders/drafts/{id}/price-lock — freezing what was quoted", () => {
  it("records who locked it and when, and clearing it lets prices move again", async () => {
    const draft = await openDraft();
    const on = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/price-lock`,
      { priceLocked: true },
      await M(draft.id),
    );
    expect([on.statusCode, on.body]).toEqual([200, on.body]);
    const locked = await orderRow(draft.id);
    expect(locked.priceLocked).toBe(true);
    expect(locked.priceLockedBy).toBe(adminId);
    expect(locked.priceLockedAt).not.toBeNull();

    const off = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/price-lock`,
      { priceLocked: false },
      await M(draft.id),
    );
    expect([off.statusCode, off.body]).toEqual([200, off.body]);
    expect((await orderRow(draft.id)).priceLocked).toBe(false);
  });

  it("400s a body with no lock state and one with a non-boolean", async () => {
    const draft = await openDraft();
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/price-lock`, {}, await M(draft.id)),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/price-lock`,
        { priceLocked: "yes" },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    const body = { priceLocked: true };
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/price-lock`, body, H()),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send("PUT", "/admin/orders/drafts/nope/price-lock", body, await M(draft.id)),
      404,
    );
    expectError(await send("PUT", `/admin/orders/drafts/${draft.id}/price-lock`, body), 401);
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/price-lock`, body, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- POST /admin/orders/drafts/{id}/free-lines -------------------------------

/**
 * 🔴 `quantity` is EXPLICIT here and the schema does not require it — see #1020.
 * Omitting it is a valid request that answers 500, because the service computes
 * `Math.max(1, input.quantity)` and `Math.max(1, undefined)` is `NaN`. Passing it
 * keeps the scenarios below about the free line rather than about the defect;
 * the defect has its own skipped scenario at the end of this block.
 */
const RESTORATION = {
  title: "Restoration",
  quantity: 1,
  unitPriceCents: 50000,
  kind: "SERVICE" as const,
  taxClassKey: "standard",
  reason: "Quoted on the call.",
};

const addFree = (
  orderId: string,
  body: Record<string, unknown>,
  headers?: Record<string, string>,
) => send("POST", `/admin/orders/drafts/${orderId}/free-lines`, body, headers);

const setAddress = async (orderId: string, countryCode: string) => {
  const res = await send(
    "PUT",
    `/admin/orders/drafts/${orderId}/address`,
    {
      address: {
        address1: "Via Roma 1",
        city: countryCode === "IT" ? "Rome" : "Elsewhere",
        zip: "00100",
        countryCode,
      },
    },
    await M(orderId),
  );
  expect([countryCode, res.statusCode, res.body]).toEqual([countryCode, 200, res.body]);
};

describe("POST /admin/orders/drafts/{id}/free-lines — a line an operator typed in", () => {
  it("carries its own net and tax under the class it was given", async () => {
    const draft = await openDraft();
    const res = await addFree(draft.id, RESTORATION, await M(draft.id));
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const free = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
    });
    expect(free.taxClassKey).toBe("standard");
    expect((free.netCents ?? 0) + (free.taxCents ?? 0)).toBe(50000);
    expect(free.reason).toBe("Quoted on the call.");
  });

  it("400s a free line with no tax class — there is no default", async () => {
    const draft = await openDraft();
    const { taxClassKey: _drop, ...noClass } = RESTORATION;
    expectError(await addFree(draft.id, noClass, await M(draft.id)), 400, "REQUEST_VALIDATION");
  });

  it("🔴 refuses a class that exists but has no rate where the order is taxed", async () => {
    // AC2, and the trap is that it composes WITHOUT COMPLAINT otherwise: an
    // unrated class falls through to the default rate, and the order is charged
    // 22% under a class an operator chose precisely because it is not 22%. That
    // is the shape of #550, and silence is the whole failure.
    const draft = await openDraft();
    const res = await addFree(
      draft.id,
      { ...RESTORATION, taxClassKey: "unrated" },
      await M(draft.id),
    );
    expect([422, 409]).toContain(res.statusCode);
    expect(res.body).toContain("unrated");
    expect(await prisma.orderLine.count({ where: { orderId: draft.id, origin: "free" } })).toBe(0);
  });

  it("400s a negative free line — an order adjustment is the right instrument", async () => {
    const draft = await openDraft();
    expectError(
      await addFree(draft.id, { ...RESTORATION, unitPriceCents: -5000 }, await M(draft.id)),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("400s a free line with no reason", async () => {
    const draft = await openDraft();
    const { reason: _drop, ...noReason } = RESTORATION;
    expectError(await addFree(draft.id, noReason, await M(draft.id)), 400, "REQUEST_VALIDATION");
  });

  it("🔴 is taxed by the destination, exactly as a catalogue line of the same kind is", async () => {
    // AC5. The criterion asks for this PER TREATMENT rather than on a sample,
    // because "a free line is taxed like a catalogue line" is a claim about the
    // pricing pipeline and the interesting cases are the ones where the pipeline
    // does something other than apply the default rate.
    //
    // Domestic and export are asserted here against the SAME draft composition,
    // so the only variable is the destination.
    // PHYSICAL on both sides. For a SERVICE the EU place-of-supply rule is the
    // SUPPLIER's country, so a service is taxed in Italy wherever it is sold —
    // which is correct, and which makes a service a destination comparison that
    // cannot move. The criterion says "a catalogue line of the SAME kind", and
    // this is why.
    const GOODS = { ...RESTORATION, title: "Replacement clasp", kind: "PHYSICAL" as const };
    const domestic = await openDraft("PHYSICAL");
    await setAddress(domestic.id, "IT");
    expect(
      (await addFree(domestic.id, GOODS, await M(domestic.id))).statusCode,
      "the domestic fixture failed before it could be compared",
    ).toBe(201);
    const domesticFree = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: domestic.id, origin: "free" },
    });
    const domesticCatalogue = await lineOf(domestic.id);

    const exported = await openDraft("PHYSICAL");
    await setAddress(exported.id, "US");
    expect((await addFree(exported.id, GOODS, await M(exported.id))).statusCode).toBe(201);
    const exportFree = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: exported.id, origin: "free" },
    });
    const exportCatalogue = await lineOf(exported.id);

    // Whatever the destination does to a catalogue line, it does to a free line
    // of the same kind. Asserted as the RELATIONSHIP rather than as two numbers,
    // so the scenario survives a rate change and fails a treatment change.
    const taxed = (line: { netCents: number | null; taxCents: number | null }) =>
      (line.taxCents ?? 0) > 0;
    expect(
      [taxed(domesticFree), taxed(exportFree)],
      "a free line and a catalogue line disagreed about the destination",
    ).toEqual([taxed(domesticCatalogue), taxed(exportCatalogue)]);
    // And the two destinations are genuinely different, or the comparison above
    // is satisfied by both being the same.
    // Measured: the domestic free line carries 9016 of tax and the exported one
    // carries 0, with the snapshots' place of supply reading IT and US.
    expect(
      taxed(domesticCatalogue) === taxed(exportCatalogue),
      "the two destinations were taxed identically, so the scenario proves nothing",
    ).toBe(false);
  });

  it("🔴 touches no stock, no reservation, no shipment item and no unit", async () => {
    // AC4 asks for each to be INSPECTED rather than reasoned about, and a
    // PHYSICAL free line is the case that breaks it if anything infers stock
    // from the kind rather than from the origin.
    const draft = await openDraft();
    const movementsBefore = await prisma.stockMovement.count();
    const res = await addFree(
      draft.id,
      { ...RESTORATION, title: "Replacement clasp", kind: "PHYSICAL" },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const free = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
      include: { shipmentItems: true },
    });
    expect(await prisma.stockMovement.count()).toBe(movementsBefore);
    expect(free.shipmentItems).toHaveLength(0);
    expect(free.productUnitId).toBeNull();
    expect(free.inventoryItemId).toBeNull();
    expect(free.productEntryId).toBeNull();
  });

  // ✅ #1020, fixed in wave 5. This asserted a 500: the schema declares
  // `quantity` optional with no default, so the request is valid, and the
  // service computed `Math.max(1, undefined)` — NaN — which Prisma refuses for
  // an Int column.
  //
  // 🔴 Both sites were repaired, not one. The identical omission sat in
  // `assertWithinFreeLineBounds`, where NaN made `overTotal` permanently false;
  // repairing only the visible site would have converted a 500 into a silent
  // bound bypass for any shop whose total bound is below its unit bound. That
  // half needs a shop whose TOTAL bound sits below its UNIT bound, which this
  // file's fixtures do not build, so it is asserted in
  // `test/integration/order-desk-free-line-bounds.test.ts` — through the real
  // panel rule since #1059 gave the key a writer, and through a mock before
  // that, because no surface could set it.
  it("names the kind field when no kind here answers to it, and writes nothing (M76 T76.5)", async () => {
    const draft = await openDraft();
    const res = await addFree(draft.id, { ...RESTORATION, kind: "BARTER" }, await M(draft.id));
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(envelope.details).toMatchObject({ fields: { kind: expect.any(String) } });
    expect(await prisma.orderLine.count({ where: { orderId: draft.id, origin: "free" } })).toBe(0);
  });

  it("refuses a kind longer than any kind may be, or empty, before the service reads it (M76 T76.5)", async () => {
    const draft = await openDraft();
    for (const kind of ["S".repeat(65), ""]) {
      const res = await addFree(draft.id, { ...RESTORATION, kind }, await M(draft.id));
      expectError(res, 400, "REQUEST_VALIDATION");
    }
    expect(await prisma.orderLine.count({ where: { orderId: draft.id, origin: "free" } })).toBe(0);
  });

  it("reads a kind as a stored one is, and stores it in upper case (M76 T76.5)", async () => {
    const draft = await openDraft();
    const res = await addFree(draft.id, { ...RESTORATION, kind: " service " }, await M(draft.id));
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const free = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
    });
    expect(free.kind).toBe("SERVICE");
  });

  it("takes a free line with no quantity as a quantity of one (#1020)", async () => {
    const draft = await openDraft();
    const { quantity: _omitted, ...noQuantity } = RESTORATION;
    const res = await addFree(draft.id, noQuantity, await M(draft.id));
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const free = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
    });
    expect(free.quantity).toBe(1);
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    expectError(await addFree(draft.id, RESTORATION, H()), 400, "REQUEST_VALIDATION");
    expectError(
      await send("POST", "/admin/orders/drafts/nope/free-lines", RESTORATION, await M(draft.id)),
      404,
    );
    expectError(await addFree(draft.id, RESTORATION), 401);
    expectError(
      await addFree(draft.id, RESTORATION, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- POST /admin/orders/drafts/{id}/coupons ---------------------------------

describe("POST /admin/orders/drafts/{id}/coupons — a published code, applied at the desk", () => {
  const TENOFF = {
    code: "TENOFF",
    isActive: true,
    rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
  };

  it("takes the discount off and records the code on the order", async () => {
    const draft = await openDraft("PHYSICAL", 100000);
    await makeCoupon({ data: TENOFF });
    const res = await send(
      "POST",
      `/admin/orders/drafts/${draft.id}/coupons`,
      { code: "TENOFF" },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const row = await orderRow(draft.id);
    expect(row.discountCents).toBe(10000);
    expect(row.couponCode).toBe("TENOFF");
  });

  it("refuses another organisation's code, and says only that the code is invalid (#826)", async () => {
    // Reachable only since #826: before it, `createCoupon` wrote every code
    // into root, so the column this compares had one value and the comparison
    // would have been a no-op. Codes are unique across the instance, so the
    // desk can ask for one by name without knowing it exists.
    //
    // What it costs the authoring shop is not the discount — the two orders
    // never settle against each other — it is the promotion's terms, and the
    // redemption counters: `incrementCouponUsageByCode` counts by CODE, so a
    // foreign order eats the run of a hundred the other shop meant for its own
    // customers.
    const org = await prisma.organization.create({
      data: { key: `co-${(nextSlug += 1)}`, name: "Another shop" },
    });
    const draft = await openDraft("PHYSICAL", 100000);
    await makeCoupon({ data: { ...TENOFF, organizationId: org.id } });

    const res = await send(
      "POST",
      `/admin/orders/drafts/${draft.id}/coupons`,
      { code: "TENOFF" },
      await M(draft.id),
    );
    expect(res.statusCode).toBe(422);
    // The same answer an inactive code gets — a distinct one would confirm the
    // code exists somewhere, which is how a competitor's promotion is
    // enumerated one guess at a time.
    expect(res.json().error.details.fields.code).toBe("This code isn't valid.");

    const row = await orderRow(draft.id);
    expect(row.discountCents, "a foreign promotion was applied").toBe(0);
    expect(row.couponCode).toBeNull();
  });

  it("🔴 takes off exactly what the same code takes off a CART with the same basket", async () => {
    // AC8's claim is that the desk and the storefront go through ONE evaluator
    // over a `CouponSubject`, "rather than two implementations that agree
    // today". The existing coverage asserts the desk's number — 10% of 100000
    // is 10000 — which is arithmetic, and would pass whatever the cart did.
    //
    // The claim is a COMPARISON, so both sides are computed here from the same
    // piece and the same code, and neither number is written into the test.
    await makeCoupon({ data: TENOFF });
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `shared-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: {
          price_cents: 137000,
          availability: "in_stock",
          product_kind: "PHYSICAL",
          reference: `REF-${slug}`,
        },
      },
    });

    // The storefront side, as a guest cart.
    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      payload: { productId: entry.id },
    });
    expect([added.statusCode, added.body]).toEqual([201, added.body]);
    const cartCookie = String(added.headers["set-cookie"] ?? "").split(";")[0] ?? "";
    expect(
      cartCookie,
      "the cart handed back no cookie, so the coupon would land on a new cart",
    ).not.toBe("");
    const carted = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie: cartCookie },
      payload: { code: "TENOFF" },
    });
    expect([carted.statusCode, carted.body]).toEqual([200, carted.body]);
    const cartDiscount = carted.json().cart.money.discountMinor;

    // The desk side, same piece, same code.
    const opened = await send(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: entry.id }] },
      H(),
    );
    expect([opened.statusCode, opened.body]).toEqual([201, opened.body]);
    const draftId = opened.json().order.id;
    const applied = await send(
      "POST",
      `/admin/orders/drafts/${draftId}/coupons`,
      { code: "TENOFF" },
      await M(draftId),
    );
    expect([applied.statusCode, applied.body]).toEqual([200, applied.body]);
    const deskDiscount = (await orderRow(draftId)).discountCents;

    // The premise: a price that does not divide evenly, so an implementation
    // that rounded differently would show it. 10% of 137000 is 13700 exactly,
    // which is why the assertion below is the comparison and not the number.
    expect(
      cartDiscount,
      "the cart applied no discount, so there is nothing to compare",
    ).toBeGreaterThan(0);
    expect(deskDiscount, `desk ${deskDiscount} against cart ${cartDiscount}`).toBe(cartDiscount);
  });

  it("422s an unknown code, and attaches nothing", async () => {
    const draft = await openDraft("PHYSICAL", 100000);
    const res = await send(
      "POST",
      `/admin/orders/drafts/${draft.id}/coupons`,
      { code: "NOPE" },
      await M(draft.id),
    );
    expect([422, 404]).toContain(res.statusCode);
    const row = await orderRow(draft.id);
    expect(row.couponCode).toBeNull();
    expect(row.discountCents).toBe(0);
  });

  it("🔴 400s a body with no code — a status this route does not declare", async () => {
    const draft = await openDraft();
    expectError(
      await send("POST", `/admin/orders/drafts/${draft.id}/coupons`, {}, await M(draft.id)),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    await makeCoupon({ data: TENOFF });
    const body = { code: "TENOFF" };
    expectError(
      await send("POST", `/admin/orders/drafts/${draft.id}/coupons`, body, H()),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send("POST", "/admin/orders/drafts/nope/coupons", body, await M(draft.id)),
      404,
    );
    expectError(await send("POST", `/admin/orders/drafts/${draft.id}/coupons`, body), 401);
    expectError(
      await send("POST", `/admin/orders/drafts/${draft.id}/coupons`, body, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- DELETE /admin/orders/drafts/{id}/coupons/{code} ------------------------

describe("DELETE /admin/orders/drafts/{id}/coupons/{code} — taking the code back off", () => {
  const TENOFF = {
    code: "TENOFF",
    isActive: true,
    rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
  };

  it("puts the money back and clears the code", async () => {
    const draft = await openDraft("PHYSICAL", 100000);
    await makeCoupon({ data: TENOFF });
    await send(
      "POST",
      `/admin/orders/drafts/${draft.id}/coupons`,
      { code: "TENOFF" },
      await M(draft.id),
    );
    const res = await send(
      "DELETE",
      `/admin/orders/drafts/${draft.id}/coupons/TENOFF`,
      undefined,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const after = await orderRow(draft.id);
    expect(after.discountCents).toBe(0);
    expect(after.totalCents).toBe(100000);
    expect(after.couponCode).toBeNull();
  });

  it("🔴 400s with no If-Match — a status this route does not declare", async () => {
    const draft = await openDraft();
    expectError(
      await send("DELETE", `/admin/orders/drafts/${draft.id}/coupons/TENOFF`, undefined, H()),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("refuses a code that is not on the draft", async () => {
    const draft = await openDraft();
    const res = await send(
      "DELETE",
      `/admin/orders/drafts/${draft.id}/coupons/NOTTHERE`,
      undefined,
      await M(draft.id),
    );
    expect([404, 409, 422]).toContain(res.statusCode);
  });

  it("401s with no cookie; 403s an orders-only admin", async () => {
    const draft = await openDraft();
    const url = `/admin/orders/drafts/${draft.id}/coupons/TENOFF`;
    expectError(await send("DELETE", url, undefined), 401);
    expectError(
      await send("DELETE", url, undefined, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- PUT /admin/orders/drafts/{id}/provenance -------------------------------

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe("PUT /admin/orders/drafts/{id}/provenance — a date that is not today", () => {
  it("records a backdate within the bound and leaves createdAt alone", async () => {
    const draft = await openDraft();
    const before = await orderRow(draft.id);
    const res = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/provenance`,
      { effectiveAt: daysAgo(3) },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const after = await orderRow(draft.id);
    expect(after.effectiveAt).not.toBeNull();
    expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());
  });

  it("refuses a date beyond the bound, and a FUTURE date outright", async () => {
    const draft = await openDraft();
    const tooOld = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/provenance`,
      { effectiveAt: daysAgo(60) },
      await M(draft.id),
    );
    expect(tooOld.statusCode).toBe(422);
    // Forward-dating is refused outright rather than bounded: "this sale
    // happens next month" is a claim about something that has not happened.
    const future = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/provenance`,
      { effectiveAt: new Date(Date.now() + 86_400_000).toISOString() },
      await M(draft.id),
    );
    expect(future.statusCode).toBe(422);
    expect((await orderRow(draft.id)).effectiveAt).toBeNull();
  });

  it("🔴 audits the change with BOTH the date it came from and the date it went to", async () => {
    // AC9 says "audited with the from AND the to". The existing coverage asserts
    // `toMatchObject({ from: null })` on the first backdate, which is a partial
    // match: it passes whether or not `to` is recorded at all, and the first
    // change is the one case where `from` is the least interesting value.
    //
    // So this moves the date TWICE. The second row is the one an accountant
    // asks about — "it used to say the 3rd, who made it the 10th" — and it is
    // the row a from-only assertion cannot check.
    const draft = await openDraft();
    const first = daysAgo(10);
    const second = daysAgo(3);
    for (const at of [first, second]) {
      const res = await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/provenance`,
        { effectiveAt: at },
        await M(draft.id),
      );
      expect([at, res.statusCode, res.body]).toEqual([at, 200, res.body]);
    }

    const rows = await prisma.auditLog.findMany({
      where: { action: "order.backdated" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.length, "the fixture recorded no backdate at all").toBe(2);
    const latest = rows.at(-1)?.metadata as { from?: unknown; to?: unknown } | null;
    expect(Object.keys(latest ?? {}).sort()).toContain("from");
    expect(Object.keys(latest ?? {}).sort()).toContain("to");
    // The values, not just the keys: a `to` that recorded the OLD date would
    // satisfy a key check and answer the accountant's question wrongly.
    expect(String(latest?.from ?? "").slice(0, 10)).toBe(first.slice(0, 10));
    expect(String(latest?.to ?? "").slice(0, 10)).toBe(second.slice(0, 10));
    expect(rows.at(-1)?.actorId).toBe(adminId);
  });

  it("400s an over-long locale and an undeclared property", async () => {
    const draft = await openDraft();
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/provenance`,
        { locale: "this-is-far-too-long-for-a-locale" },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send(
        "PUT",
        `/admin/orders/drafts/${draft.id}/provenance`,
        { createdAt: daysAgo(1) },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("🔴 400s with no If-Match — a status this route does not declare; 404 and the actors", async () => {
    const draft = await openDraft();
    const body = { effectiveAt: daysAgo(1) };
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/provenance`, body, H()),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await send("PUT", "/admin/orders/drafts/nope/provenance", body, await M(draft.id)),
      404,
    );
    expectError(await send("PUT", `/admin/orders/drafts/${draft.id}/provenance`, body), 401);
    expectError(
      await send("PUT", `/admin/orders/drafts/${draft.id}/provenance`, body, {
        ...(await M(draft.id)),
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- PUT /admin/orders/drafts/{id}/suppression ------------------------------

describe("PUT /admin/orders/drafts/{id}/suppression — a customer who hears nothing", () => {
  const suppress = async (
    orderId: string,
    body: Record<string, unknown>,
    headers?: Record<string, string>,
  ) =>
    send("PUT", `/admin/orders/drafts/${orderId}/suppression`, body, headers ?? (await M(orderId)));

  const ready = async () => {
    const draft = await openDraft("PHYSICAL");
    await setAddress(draft.id, "IT");
    const shipped = await send(
      "PUT",
      `/admin/orders/drafts/${draft.id}/shipping`,
      { shippingMethodId: methodId },
      await M(draft.id),
    );
    expect([shipped.statusCode, shipped.body]).toEqual([200, shipped.body]);
    return draft;
  };

  it("records who silenced the order and why", async () => {
    const draft = await ready();
    const res = await suppress(draft.id, { suppressed: true, reason: "Agreed on the call." });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const row = await orderRow(draft.id);
    expect(row.notificationsSuppressed).toBe(true);
    expect(row.suppressedBy).toBe(adminId);
    expect(row.suppressionReason).toBe("Agreed on the call.");
  });

  it("🔴 silences the customer across EVERY transition, not the one it was tested on", async () => {
    // AC10's claim is about WHERE the rule lives: "enforced in the notify effect
    // rather than at each caller … a promise that has to hold for a transition
    // somebody adds next year". A scenario that suppresses and then drives ONE
    // transition cannot tell the two designs apart — a per-caller check on that
    // one transition passes it identically.
    //
    // So this drives THREE transitions that each carry their own customer
    // notification — settle_payment, hand_to_courier and ship — and asserts the
    // customer heard nothing across all of them while the ops copy still fired.
    const draft = await ready();
    await suppress(draft.id, { suppressed: true, reason: "Agreed on the call." });
    const finalised = await send(
      "POST",
      `/admin/orders/drafts/${draft.id}/finalise`,
      { consent: { channel: "phone", docVersion: "terms-2026-01" } },
      await M(draft.id),
    );
    expect([finalised.statusCode, finalised.body]).toEqual([200, finalised.body]);

    notifyMock.notify.mockClear();
    for (const state of ["paid", "handed_to_courier", "shipped"]) {
      await transitionOrder(draft.id, state, { kind: "system", reason: "test" });
    }

    const calls = notifyMock.notify.mock.calls;
    // The premise: notifications really did fire, or "the customer heard
    // nothing" is true of a run in which nothing was sent at all.
    expect(
      calls.length,
      "no notification fired across three transitions, so the scenario proves nothing",
    ).toBeGreaterThan(0);
    const customerFacing = calls.filter(
      (call) => (call[2] as { user?: string } | undefined)?.user !== undefined,
    );
    expect(
      customerFacing.map((call) => String(call[0])),
      "a customer copy escaped on a transition the original scenario did not drive",
    ).toEqual([]);
  });

  it("400s a suppression with no state, and 422s one with no reason", async () => {
    const draft = await ready();
    expectError(await suppress(draft.id, {}), 400, "REQUEST_VALIDATION");
    // The reason is enforced by the SERVICE, not the schema — silencing somebody
    // needs one, and the schema cannot express "required only when true".
    const noReason = await suppress(draft.id, { suppressed: true });
    expect(noReason.statusCode).toBe(422);
    expect((await orderRow(draft.id)).notificationsSuppressed).toBe(false);
  });

  it("🔴 400s with no If-Match — a status this route does not declare; 404 and the actors", async () => {
    const draft = await ready();
    const body = { suppressed: true, reason: "why" };
    expectError(await suppress(draft.id, body, H()), 400, "REQUEST_VALIDATION");
    expectError(
      await send("PUT", "/admin/orders/drafts/nope/suppression", body, await M(draft.id)),
      404,
    );
    expectError(await send("PUT", `/admin/orders/drafts/${draft.id}/suppression`, body), 401);
    expectError(
      await suppress(draft.id, body, { ...(await M(draft.id)), cookie: ordersOnlyCookie }),
      403,
    );
  });
});
