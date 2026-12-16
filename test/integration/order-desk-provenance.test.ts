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

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { taxReport } = await import("../../src/services/reports/tax-report.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");

/**
 * M39 T39.1h — everything that should DIFFER about a desk order.
 *
 * Recorded deliberately rather than inferred later from a missing consent
 * record, which is what the alternative would be.
 */
describe("order provenance (M39 T39.1h)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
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
    adminId = admin.id;
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
  });

  const H = () => ({ cookie: adminCookie });
  const at = (version: number) => ({ ...H(), "if-match": String(version) });
  let nextSlug = 0;

  async function openDraft(extra: Record<string, unknown> = {}) {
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
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entry.id }], ...extra },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  const versionOf = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).version;

  const finalise = async (id: string) =>
    app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${id}/finalise`,
      headers: at(await versionOf(id)),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });

  const setProvenance = async (id: string, body: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${id}/provenance`,
      headers: at(await versionOf(id)),
      payload: body,
    });

  it("AC1 — createdByAdminId names the operator and cannot be set from a body", async () => {
    const draft = await openDraft();
    // Attempting it is refused by the schema — an order that says it was built
    // by somebody else is worse than one that says nothing.
    const attempted = await setProvenance(draft.id, { createdByAdminId: "someone-else" });
    expect(attempted.statusCode).toBe(400);

    const res = await finalise(draft.id);
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.createdByAdminId).toBe(adminId);
  });

  it("AC7 — the referrer is recorded and never affects pricing", async () => {
    const referrer = await prisma.user.create({ data: { email: "introducer@x.com" } });
    const draft = await openDraft();
    const before = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });

    const res = await setProvenance(draft.id, { referrerUserId: referrer.id });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.referrerUserId).toBe(referrer.id);
    // Attribution and discounting are different powers.
    expect(after.totalCents).toBe(before.totalCents);
    expect(after.netCents).toBe(before.netCents);
    expect(after.vatCents).toBe(before.vatCents);

    const unknown = await setProvenance(draft.id, { referrerUserId: "nobody" });
    expect(unknown.statusCode).toBe(422);
  });

  it("AC4 — a backdate beyond the bound is refused; within it, recorded", async () => {
    const draft = await openDraft();
    const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

    // The default bound is 30 days.
    const tooOld = await setProvenance(draft.id, { effectiveAt: daysAgo(60) });
    expect(tooOld.statusCode).toBe(422);

    // Forward-dating is refused outright rather than bounded: "this sale
    // happens next month" is a claim about something that has not happened.
    const future = await setProvenance(draft.id, {
      effectiveAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(future.statusCode).toBe(422);

    const ok = await setProvenance(draft.id, { effectiveAt: daysAgo(3) });
    expect([ok.statusCode, ok.body]).toEqual([200, ok.body]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.effectiveAt).not.toBeNull();

    // Audited with the FROM and the TO — "an operator changed the date" without
    // both is not an answer to what an accountant will ask.
    const audit = await prisma.auditLog.findMany({ where: { action: "order.backdated" } });
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.at(-1)?.metadata).toMatchObject({ from: null });
  });

  it("AC5 — createdAt never moves, and a report keys on the effective date", async () => {
    const draft = await openDraft();
    const created = (await prisma.order.findUniqueOrThrow({ where: { id: draft.id } })).createdAt;

    // A sale agreed 20 days ago, entered today.
    const backdated = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    await setProvenance(draft.id, { effectiveAt: backdated.toISOString() });
    await finalise(draft.id);
    // Settle it so it reaches the report at all.
    await prisma.order.update({
      where: { id: draft.id },
      data: { paymentStatus: "PAID", paidAt: new Date() },
    });

    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.createdAt.getTime()).toBe(created.getTime());

    // The report window covers the EFFECTIVE date and not today, so an order
    // that reaches it at all is one keyed on the date the sale happened.
    const windowStart = new Date(backdated.getTime() - 86_400_000);
    const windowEnd = new Date(backdated.getTime() + 86_400_000);
    const report = await taxReport({
      from: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      to: new Date(Date.now() + 86_400_000),
      granularity: "day",
      organizationId: "org_root",
    });
    // The report groups by PERIOD, and the period this order lands in is the
    // day the sale happened rather than the day it was entered.
    const backdatedDay = backdated.toISOString().slice(0, 10);
    const todayDay = new Date().toISOString().slice(0, 10);
    const periods = report.groups.map((group) => group.period);
    expect(periods).toContain(backdatedDay);
    expect(periods).not.toContain(todayDay);
    void windowStart;
    void windowEnd;
  });

  it("AC6 — every order carries a locale, and a suppressed order tells nobody", async () => {
    const draft = await openDraft({ locale: "it" });
    let row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.locale).toBe("it");

    const suppressed = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/suppression`,
      headers: at(await versionOf(draft.id)),
      payload: { suppressed: true, reason: "Agreed everything on the call." },
    });
    expect([suppressed.statusCode, suppressed.body]).toEqual([200, suppressed.body]);

    row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.notificationsSuppressed).toBe(true);
    expect(row.suppressedBy).toBe(adminId);
    expect(row.suppressionReason).toBe("Agreed everything on the call.");

    // AC2 — and the customer really does hear nothing. Asserted by driving the
    // order to PAID, which is the transition that actually sends a customer
    // confirmation; finalisation itself sends none, so asserting on it would
    // have passed whether suppression worked or not.
    await finalise(draft.id);
    mockNotify.notify.mockClear();
    await transitionOrder(draft.id, "paid", { kind: "system", reason: "test" });

    const events = mockNotify.notify.mock.calls.map((call) => String(call[0]));
    const customerFacing = mockNotify.notify.mock.calls.filter(
      (call) => (call[2] as { user?: string } | undefined)?.user !== undefined,
    );
    // The OPS copy still fires — suppressing what the business is told is a
    // different decision and nobody asked for it.
    expect(events.some((event) => event.endsWith(".ops"))).toBe(true);
    expect(customerFacing).toHaveLength(0);
  });

  it("AC3 — suppression needs its own capability, and without it notifications stand", async () => {
    const draft = await openDraft();
    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "desk_edit_only", name: "Desk edit", isSystem: false, level: 40 },
    });
    // `orders:manage` gives the desk nothing; `order_desk:manage` gives edit but
    // this endpoint asks for `order_desk.process`, which that alias does grant —
    // so the meaningful refusal is an operator with neither.
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "orders:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });

    const res = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/suppression`,
      headers: {
        cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}`,
        "if-match": String(await versionOf(draft.id)),
      },
      payload: { suppressed: true, reason: "no" },
    });
    expect(res.statusCode).toBe(403);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.notificationsSuppressed).toBe(false);
  });

  it("a suppression with no reason is refused — silencing somebody needs one", async () => {
    const draft = await openDraft();
    const res = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/suppression`,
      headers: at(await versionOf(draft.id)),
      payload: { suppressed: true },
    });
    expect(res.statusCode).toBe(422);
  });

  it("a STOREFRONT order carries a locale too — this is not a desk-only column", async () => {
    // The snapshot exists so that any order can be notified in the language it
    // was placed in; a column only the desk fills would be half a feature.
    await prisma.setting.create({
      data: {
        key: "checkout_guest_enabled",
        group: "commerce",
        label: "checkout_guest_enabled",
        type: "BOOLEAN",
        value: true,
      },
    });
    await bustSaleRules();
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "storefront-piece",
        slug: `storefront-${(nextSlug += 1)}`,
        status: "PUBLISHED",
        data: { price_cents: 50000, availability: "in_stock", product_kind: "SERVICE" },
      },
    });
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = `cart_token=${start.cookies.find((c) => c.name === "cart_token")!.value}`;
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: entry.id },
    });
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie, "accept-language": "fa" },
      payload: { email: "guest@x.com", consentAccepted: true },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: res.json().order.id } });
    expect(row.locale).toBeTruthy();
  });
});
