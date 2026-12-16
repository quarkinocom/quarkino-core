import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");

/**
 * M39 T39.2a / T39.2b — a line an operator typed in.
 *
 * The thing being tested is that a free line is a different ORIGIN and not a
 * different calculation: same money computation, same invoice, same tax report,
 * and no contact with stock whatsoever.
 */
describe("free-form order lines (M39 T39.2)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let customerId: string;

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
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    await prisma.country.createMany({
      data: [{ code: "IT", name: "Italy", isEu: true }],
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const reduced = await prisma.taxClass.create({ data: { key: "reduced", name: "Reduced" } });
    // A class with NO rate anywhere — the trap AC3 is about.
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
    await bustCurrencyCache();
    await bustSaleRules();

    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
  });

  const H = () => ({ cookie: adminCookie });

  /**
   * The headers a MUTATING desk call needs (M39 T39.1i): the admin cookie plus
   * the version the caller has read, as `If-Match`. Read from the row rather
   * than threaded through the test, so a test never accidentally asserts on a
   * version it invented.
   */
  const M = async (orderId: string) => ({
    ...H(),
    "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
  });
  let nextSlug = 0;

  async function openDraft(kind = "SERVICE", priceCents = 100000) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock", product_kind: kind },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entry.id }] },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  const addFree = async (id: string, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${id}/free-lines`,
      headers: await M(id),
      payload: body,
    });

  const RESTORATION = {
    title: "Restoration, 3 hours",
    quantity: 3,
    unitPriceCents: 10000,
    kind: "SERVICE",
    taxClassKey: "reduced",
    reason: "Agreed with the client on the call.",
  };

  it("AC1 — a free line carries its own net and tax, under the class it was given", async () => {
    const draft = await openDraft();
    const res = await addFree(draft.id, RESTORATION);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: draft.id },
      include: { lines: true },
    });
    const free = order.lines.find((line) => line.origin === "free")!;
    expect(free).toMatchObject({
      title: "Restoration, 3 hours",
      quantity: 3,
      unitPriceCents: 10000,
      kind: "SERVICE",
      taxClassKey: "reduced",
      reason: "Agreed with the client on the call.",
      productEntryId: null,
      productUnitId: null,
    });

    // €300 inclusive of 10% is €272.73 net + €27.27 tax — the CHOSEN class,
    // which is only true because #550 made a line's own class resolve.
    expect(free.netCents).toBe(27273);
    expect(free.taxCents).toBe(2727);

    // The order's breakdown prints both rates rather than one averaged fiction.
    expect(
      (order.taxBreakdown as { percent: number; amountMinor: number }[]).map((c) => [
        c.percent,
        c.amountMinor,
      ]),
    ).toEqual([
      [22, 18033],
      [10, 2727],
    ]);
    expect(order.subtotalCents).toBe(130000);
    expect(order.totalCents).toBe(130000);
    // The lines still sum to the order, to the cent.
    const lineGross = order.lines.reduce((s, l) => s + (l.netCents ?? 0) + (l.taxCents ?? 0), 0);
    expect(lineGross).toBe(order.totalCents);
  });

  it("a draft whose currency was since deactivated still takes a free line, and never answers 404 (#1119)", async () => {
    // #1119 read `getCurrency`'s 404 in this path's call graph, through
    // `buildPriceContext`, as the order's own stored currency. At runtime the
    // desk never passes that currency: `compositionInputFor` prices a draft in
    // the shop's current currency, and the pinned-currency lookup is caught.
    // Pinned here, so the registry's reason for the row is a fact.
    const draft = await openDraft();
    await prisma.currency.create({
      data: { code: "USD", name: "Dollar", symbol: "$", minorUnit: 2, isDefault: false },
    });
    await prisma.currency.update({
      where: { code: "EUR" },
      data: { isActive: false, isDefault: false },
    });
    await prisma.currency.update({ where: { code: "USD" }, data: { isDefault: true } });
    await bustCurrencyCache();

    const res = await addFree(draft.id, RESTORATION);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
  });

  it("AC2 — a free line with no tax class is refused; there is no default", async () => {
    const draft = await openDraft();
    const { taxClassKey: _omitted, ...withoutClass } = RESTORATION;
    const res = await addFree(draft.id, withoutClass);
    expect(res.statusCode).toBe(400);

    const lines = await prisma.orderLine.count({ where: { orderId: draft.id, origin: "free" } });
    expect(lines).toBe(0);
  });

  it("AC3 — a class with no rate where the order is taxed is refused, by name", async () => {
    const draft = await openDraft();
    const unknown = await addFree(draft.id, { ...RESTORATION, taxClassKey: "no-such-class" });
    expect(unknown.statusCode).toBe(422);

    // The subtler one: the class EXISTS and simply has no rate in this zone. It
    // would otherwise compose without complaint and charge the default rate —
    // the shape of #550, and exactly what an explicit choice must prevent.
    const unrated = await addFree(draft.id, { ...RESTORATION, taxClassKey: "unrated" });
    expect(unrated.statusCode).toBe(422);
    expect(unrated.json().error.message).toContain("unrated");
  });

  it("AC4 — a free line touches no stock at all", async () => {
    const draft = await openDraft();
    const movementsBefore = await prisma.stockMovement.count();
    // A PHYSICAL free line — a replacement clasp — is the case that would break
    // it if anything inferred stock from the kind rather than from the origin.
    const res = await addFree(draft.id, {
      ...RESTORATION,
      title: "Replacement clasp",
      kind: "PHYSICAL",
      taxClassKey: "standard",
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    // The draft's catalogue line is a SERVICE and holds nothing either, so the
    // count is zero — what matters is that the PHYSICAL free line added none.
    expect(await prisma.reservation.count({ where: { orderId: draft.id } })).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(movementsBefore);
    const free = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
      include: { shipmentItems: true },
    });
    expect(free.shipmentItems).toHaveLength(0);
    expect(free.productUnitId).toBeNull();
    expect(free.inventoryItemId).toBeNull();
  });

  it("AC6 — a PHYSICAL free line makes the order need shipping; a SERVICE one does not", async () => {
    const digitalDraft = await openDraft("DIGITAL", 50000);
    await addFree(digitalDraft.id, RESTORATION);
    let row = await prisma.order.findUniqueOrThrow({ where: { id: digitalDraft.id } });
    expect(row.deliveryType).toBe("DIGITAL");

    await addFree(digitalDraft.id, {
      ...RESTORATION,
      title: "Replacement clasp",
      kind: "PHYSICAL",
      taxClassKey: "standard",
      quantity: 1,
    });
    row = await prisma.order.findUniqueOrThrow({ where: { id: digitalDraft.id } });
    // Nothing has been quoted yet, but the requirement is now real — finalising
    // without a courier is refused, which is where the gate lives.
    expect(row.shippingCents).toBe(0);
    const finalise = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${digitalDraft.id}/finalise`,
      headers: await M(digitalDraft.id),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });
    expect(finalise.statusCode).toBe(400);
  });

  it("refuses a negative free line — an order discount is the right instrument", async () => {
    const draft = await openDraft();
    const res = await addFree(draft.id, { ...RESTORATION, unitPriceCents: -5000 });
    expect(res.statusCode).toBe(400);
  });

  it("AC3 (T39.2b) — a free line with no reason is refused", async () => {
    const draft = await openDraft();
    const { reason: _omitted, ...withoutReason } = RESTORATION;
    const res = await addFree(draft.id, withoutReason);
    expect(res.statusCode).toBe(400);
    // …and whitespace is not a reason. It passes the schema's `minLength: 1`
    // and is refused by the service, which is where the rule belongs: no caller
    // can reach past a route to get around it.
    const blank = await addFree(draft.id, { ...RESTORATION, reason: "   " });
    expect(blank.statusCode).toBe(422);
  });

  it("AC1/AC2 (T39.2b) — above the bound needs a capability, and records who used it", async () => {
    const draft = await openDraft();
    // The default per-unit bound is €5,000.00.
    const big = { ...RESTORATION, quantity: 1, unitPriceCents: 900_000 };

    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "desk_only", name: "Desk only", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });

    const clerkHeaders = async () => ({
      ...(await M(draft.id)),
      cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}`,
    });
    const refused = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: await clerkHeaders(),
      payload: big,
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.message).toBeTruthy();

    // The same operator, given the pricing capability, may — and it is recorded.
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_discounts:manage" },
    });
    await invalidateUser(clerk.id);
    const allowed = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: await clerkHeaders(),
      payload: big,
    });
    expect([allowed.statusCode, allowed.body]).toEqual([201, allowed.body]);
    const free = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
    });
    expect(free.boundOverriddenBy).toBe(clerk.id);
  });

  it("AC5 (T39.2b) — a shop that never opened the panel is still bounded", async () => {
    // The sale panel carries no bound at all here; the code default is the
    // floor, so "unset" can never mean "no limit".
    const { getFreeLineBounds } = await import("../../src/services/commerce/commerce-settings.js");
    const bounds = await getFreeLineBounds("product");
    expect(bounds.maxUnitCents).toBe(500_000);
    expect(bounds.maxTotalCents).toBe(2_000_000);
  });

  it("AC4/AC8 — free-line revenue is separable from catalogue revenue", async () => {
    const draft = await openDraft();
    await addFree(draft.id, RESTORATION);

    // The `origin` column is the split, and it is indexed for exactly this.
    const byOrigin = await prisma.orderLine.groupBy({
      by: ["origin"],
      where: { orderId: draft.id },
      _sum: { netCents: true, taxCents: true },
    });
    const free = byOrigin.find((row) => row.origin === "free")!;
    const catalogue = byOrigin.find((row) => row.origin === "catalogue")!;
    expect(free._sum.netCents).toBe(27273);
    expect(catalogue._sum.netCents).toBe(81967);
    // …and under its own class, so a tax report groups it correctly. The
    // catalogue line's class is null, which means "the order's default" — the
    // free line is the only one that had to choose.
    const lines = await prisma.orderLine.findMany({ where: { orderId: draft.id } });
    expect(lines.map((l) => [l.origin, l.taxClassKey]).sort()).toEqual([
      ["catalogue", null],
      ["free", "reduced"],
    ]);
  });

  it("every free line is audited with its amount, class and reason", async () => {
    const draft = await openDraft();
    await addFree(draft.id, RESTORATION);
    const rows = await prisma.auditLog.findMany({ where: { action: "order.free_line_add" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toMatchObject({
      unitPriceCents: 10000,
      quantity: 3,
      taxClassKey: "reduced",
      reason: "Agreed with the client on the call.",
    });
  });
});
