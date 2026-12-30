import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * 🔴 The discretionary-spend bound fires when the quantity is OMITTED (#1020).
 *
 * `POST /admin/orders/drafts/{id}/free-lines` answered 500 for a body that
 * omits `quantity`, which the schema explicitly permits: the insert computed
 * `Math.max(1, undefined)` — `NaN` — and Prisma refuses that for an `Int`.
 *
 * The visible half is the 500 and it is asserted at the endpoint, in
 * `order-desk-judgement.test.ts`. **This file exists for the other half**, and
 * the issue is emphatic about why:
 *
 * > fixing `:1286` alone converts a 500 into a silent bound bypass.
 *
 * `assertWithinFreeLineBounds` carries the identical omission, so `lineTotal`
 * is `NaN`, `NaN > n` is `false`, and `overTotal` never fires. It is not
 * exploitable while the insert 500s first — which is exactly what makes it the
 * dangerous half: repair the visible site, the 500 disappears, and the total
 * bound is dead for any shop that set one below its unit bound.
 *
 * ## The bounds are the SHOP's, written where a shop writes them (#1059)
 *
 * This file used to mock `getFreeLineBounds`, because the two keys were
 * registered on no panel and in no legacy list and no surface could set them.
 * W5.9 put them on the `order_desk` panel, so the fixture now writes the rule
 * the way an operator does — onto the content type — and the scenario drives the
 * real resolve chain end to end.
 *
 * That matters beyond tidiness. A mock proves the SERVICE honours a number it is
 * handed; it cannot prove the number a shop types ever arrives. Those are
 * different claims, and #1059 is precisely the case where the second was false
 * while the first was true.
 */

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/** Deliberately BELOW the unit bound — see the file header. */
const BOUNDS = { maxUnitCents: 500_000, maxTotalCents: 10_000 };

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");

describe("a free line's TOTAL bound, with the quantity omitted (#1020)", () => {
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
        config: {
          sale: {
            enabled: true,
            values: {
              tax_behavior: "INCLUSIVE",
              // 🔴 The shop's own bounds, through the resolve chain a panel
              // write goes through (#1059). The TOTAL sits below the UNIT one,
              // which is the shape only `overTotal` can catch.
              order_free_line_max_unit_cents: BOUNDS.maxUnitCents,
              order_free_line_max_total_cents: BOUNDS.maxTotalCents,
            },
          },
        },
      },
    });
    await prisma.country.createMany({ data: [{ code: "IT", name: "Italy", isEu: true }] });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
    await bustSaleRules();

    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    customerId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
  });

  const M = async (orderId: string) => ({
    cookie: adminCookie,
    "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
  });

  let nextSlug = 0;
  async function openDraft() {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: 100000, availability: "in_stock", product_kind: "SERVICE" },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: adminCookie },
      payload: { userId: customerId, lines: [{ productEntryId: entry.id }] },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  /** Under the unit bound, over the total bound, and no `quantity`. */
  const OVER_TOTAL = {
    title: "Restoration",
    unitPriceCents: 50_000,
    kind: "SERVICE",
    taxClassKey: "standard",
    reason: "Agreed with the client on the call.",
  };

  it("the premise: this shop's TOTAL bound is below its UNIT bound", async () => {
    // Without this the scenario below could pass because the unit bound caught
    // the line, which is the check that was never broken. The whole defect is
    // the case where `overTotal` is the only one that can fire.
    const { getFreeLineBounds } = await import("../../src/services/commerce/commerce-settings.js");
    const bounds = await getFreeLineBounds("product");
    // 🔴 And the figures are the ones the fixture WROTE, not the code defaults.
    // Without this the premise holds trivially for any shop, and the scenario
    // would be measuring the default bounds while claiming to measure a rule.
    expect(bounds).toEqual(BOUNDS);
    expect(bounds.maxTotalCents).toBeLessThan(bounds.maxUnitCents);
    expect(OVER_TOTAL.unitPriceCents).toBeLessThanOrEqual(bounds.maxUnitCents);
    expect(OVER_TOTAL.unitPriceCents).toBeGreaterThan(bounds.maxTotalCents);
  });

  /**
   * An operator who may work the desk and may NOT wave a line past the bound.
   *
   * 🔴 Built out of real capabilities rather than a super-admin, because the
   * bound is not a wall: a caller holding `order_discounts:manage` is SUPPOSED
   * to get past it, so a test that used one would report "accepted" whether the
   * bound fired or not.
   */
  async function deskClerk() {
    const clerk = await prisma.user.create({
      data: { email: `clerk-${nextSlug}@x.com`, role: "ADMIN" },
    });
    const role = await prisma.role.create({
      data: { key: `desk_only_${nextSlug}`, name: "Desk only", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    return {
      id: clerk.id,
      roleId: role.id,
      cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}`,
    };
  }

  it("🔴 refuses it, and refuses it on the TOTAL bound rather than the unit one", async () => {
    const draft = await openDraft();
    const clerk = await deskClerk();
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: { ...(await M(draft.id)), cookie: clerk.cookie },
      payload: OVER_TOTAL,
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toContain("€5,000.00 per unit or €100.00 per line");
    expect(await prisma.orderLine.count({ where: { orderId: draft.id, origin: "free" } })).toBe(0);
  });

  it("the same line UNDER the total bound is accepted, so the refusal is the bound", async () => {
    // Without this, a refusal that came from anything else about the body —
    // the missing quantity itself, the tax class, the reason — would satisfy
    // the scenario above.
    const draft = await openDraft();
    const clerk = await deskClerk();
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: { ...(await M(draft.id)), cookie: clerk.cookie },
      payload: { ...OVER_TOTAL, unitPriceCents: 5_000 },
    });

    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const line = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
    });
    expect(line.quantity, "an omitted quantity is a quantity of one").toBe(1);
  });

  it("🔴 the UNIT bound is the shop's too: moved down, it refuses what it used to accept (#1059)", async () => {
    // AC5 of W5.9, on the other of the two money bounds. The shop above sets its
    // unit bound to the code default, so this case moves it — a line at €300 is
    // ordinary under the €5,000 default and must be refused under a €100 rule.
    //
    // Both halves, against the SAME shop: a bound that refused everything would
    // satisfy the first assertion on its own.
    await prisma.contentType.update({
      where: { key: "product" },
      data: {
        config: {
          sale: {
            enabled: true,
            values: {
              tax_behavior: "INCLUSIVE",
              order_free_line_max_unit_cents: 10_000,
              order_free_line_max_total_cents: 1_000_000,
            },
          },
        },
      },
    });
    await bustSaleRules();

    const draft = await openDraft();
    const clerk = await deskClerk();
    const line = { ...OVER_TOTAL, unitPriceCents: 30_000 };

    const refused = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: { ...(await M(draft.id)), cookie: clerk.cookie },
      payload: line,
    });
    expect(refused.statusCode, refused.body).toBe(422);

    const accepted = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: { ...(await M(draft.id)), cookie: clerk.cookie },
      payload: { ...line, unitPriceCents: 9_000 },
    });
    expect([accepted.statusCode, accepted.body]).toEqual([201, accepted.body]);
  });

  it("an operator holding the override may write it anyway, and it is recorded", async () => {
    const draft = await openDraft();
    const clerk = await deskClerk();
    await prisma.roleCapability.create({
      data: { roleId: clerk.roleId, capability: "order_discounts:manage" },
    });
    await invalidateUser(clerk.id);

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: { ...(await M(draft.id)), cookie: clerk.cookie },
      payload: OVER_TOTAL,
    });

    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const line = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, origin: "free" },
    });
    expect(line.quantity).toBe(1);
    expect(line.boundOverriddenBy).toBe(clerk.id);
  });
});
