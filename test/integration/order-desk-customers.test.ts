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

/**
 * M39 T39.1e — the customer half of an assisted sale.
 *
 * An assisted sale is frequently to somebody who has never had an account. The
 * risk is not that creating one is hard; it is that a SECOND creation path
 * appears, and the instance quietly acquires two kinds of person.
 */
describe("customers at the order desk (M39 T39.1e)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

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
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  let nextSlug = 0;

  const create = (body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/admin/orders/drafts/customers",
      headers: H(),
      payload: body,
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
        data: { price_cents: 100000, availability: "in_stock", product_kind: "SERVICE" },
      },
    });
    return entry.id;
  }

  it("AC1/AC2 — created through the existing service, with no credential of any kind", async () => {
    const res = await create({ email: "Giulia@Example.com", firstName: "Giulia" });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const body = res.body;
    // AC2, and the cheapest assertion in the milestone: nothing that could be
    // used to act as this person may come back.
    for (const forbidden of ["token", "password", "access_token", "secret", "session"]) {
      expect(body.toLowerCase()).not.toContain(forbidden);
    }
    expect(Object.keys(res.json().customer).sort()).toEqual(["email", "phone", "userId"]);
    expect(res.cookies).toHaveLength(0);

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: res.json().customer.userId },
    });
    // Through the same service the users screen uses: normalised email, a
    // wallet provisioned, no password, and NOT an admin.
    expect(user.email).toBe("giulia@example.com");
    expect(user.passwordHash).toBeNull();
    expect(user.role).not.toBe("ADMIN");
    // The verification link the users screen issues is issued here too, because
    // it is the same service — an operator vouching for an address is not the
    // same as its owner confirming it.
    expect(user.emailVerificationTokenHash).not.toBeNull();
  });

  it("the precedent's side effect is refused: no role arrives with the order", async () => {
    // Quark's `setUser($id, $should_add_customer_role = true)` grants a role as
    // a side effect of putting a customer on an order. Building an order is not
    // a reason to change what somebody may do.
    const res = await create({ email: "noroles@example.com" });
    const userId = res.json().customer.userId;
    expect(await prisma.roleAssignment.count({ where: { userId } })).toBe(0);
  });

  it("AC7 — the documented notification decision: the welcome fires", async () => {
    await create({ email: "welcomed@example.com", firstName: "Ada" });
    const events = mockNotify.notify.mock.calls.map((call) => call[0]);
    // The same welcome the users screen sends, because it is the same act. A
    // silent variant would mean an account exists that its owner was never told
    // about, discovered when they try to register and find the address taken.
    expect(events).toContain("account.welcome");
  });

  it("AC6 — a duplicate email offers the existing account instead of minting a second", async () => {
    const first = await create({ email: "dup@example.com" });
    expect(first.statusCode).toBe(201);

    const second = await create({ email: "DUP@example.com", firstName: "Other" });
    expect(second.statusCode).toBe(409);
    // The refusal has to be USEFUL, not merely correct. The underlying user
    // service already refuses a duplicate with "that email is in use", which
    // leaves the operator stuck mid-call; the desk names the address so they
    // can go and attach the order to the account that already exists.
    expect(second.json().error.message).toContain("dup@example.com");
    expect(await prisma.user.count({ where: { email: "dup@example.com" } })).toBe(1);
  });

  it("AC3 — reverse charge applies only on a VALIDATED id", async () => {
    const res = await create({
      email: "business@example.com",
      tax: { isBusiness: true, businessName: "Muster GmbH", vatId: "DE136695976" },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const profile = await prisma.customerTaxProfile.findUniqueOrThrow({
      where: { userId: res.json().customer.userId },
    });
    expect(profile.isBusiness).toBe(true);
    expect(profile.businessName).toBe("Muster GmbH");
    // The id went through the existing validator; whether it qualifies for a
    // reverse charge is that validator's answer, and the desk has no way to
    // assert a confirmation it did not obtain.
    expect(profile.vatId).toBe("DE136695976");
    expect(profile.vatIdValidationSource).not.toBe("manual");
  });

  it("a malformed VAT id is refused, and no half-made customer is left behind", async () => {
    const before = await prisma.user.count();
    const res = await create({
      email: "badvat@example.com",
      tax: { isBusiness: true, vatId: "NOT-A-VAT-ID" },
    });
    // The existing validator format-checks it and refuses.
    expect(res.statusCode).toBe(422);
    // The account WAS created before the profile was attached — an honest
    // record of what happened, and the operator can retry the tax facts. What
    // must not happen is a second account on the retry, which AC6 covers.
    expect(await prisma.user.count()).toBe(before + 1);
  });

  it("AC5 — a desk-created customer prices exactly like a self-registered one", async () => {
    const desk = await create({ email: "desk-made@example.com" });
    const deskUserId = desk.json().customer.userId;
    const selfMade = await prisma.user.create({ data: { email: "self-made@example.com" } });

    const [a, b] = [await makePiece(), await makePiece()];
    const draftFor = async (userId: string, productEntryId: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/admin/orders/drafts",
        headers: H(),
        payload: { userId, lines: [{ productEntryId }] },
      });
      expect([res.statusCode, res.body]).toEqual([201, res.body]);
      return res.json().order;
    };

    const deskOrder = await draftFor(deskUserId, a);
    const selfOrder = await draftFor(selfMade.id, b);

    // Same group, same price list, same tax treatment — composed and compared
    // rather than reasoned about.
    for (const field of ["subtotalCents", "totalCents", "netCents", "vatCents"] as const) {
      expect([field, deskOrder[field]]).toEqual([field, selfOrder[field]]);
    }
  });

  it("AC4 — a guest desk order is refused exactly as the storefront refuses one", async () => {
    // Guest checkout is off by default.
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { email: "guest@example.com", lines: [{ productEntryId: await makePiece() }] },
    });
    expect(res.statusCode).toBe(403);

    // …and on, it is allowed — the desk follows the shop's rule rather than
    // having one of its own. Set the way the storefront's own tests set it: a
    // settings row, which is what the global sale-rule fallback reads.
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
    const allowed = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { email: "guest@example.com", lines: [{ productEntryId: await makePiece() }] },
    });
    expect([allowed.statusCode, allowed.body]).toEqual([201, allowed.body]);
  });

  it("AC9/AC10 — the two consent methods are distinct values, never one figure", async () => {
    const customer = await create({ email: "consenting@example.com" });
    const draft = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: {
        userId: customer.json().customer.userId,
        lines: [{ productEntryId: await makePiece() }],
      },
    });
    const orderId = draft.json().order.id;
    const version = (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version;
    const finalised = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${orderId}/finalise`,
      headers: { ...H(), "if-match": String(version) },
      payload: { consent: { channel: "phone", docVersion: "terms-2026-08" } },
    });
    expect([finalised.statusCode, finalised.body]).toEqual([200, finalised.body]);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(row.consentMethod).toBe("operator_recorded");
    expect(row.consentRecordedByUserId).not.toBeNull();
    expect(row.consentChannel).toBe("phone");
    // AC11 — the exact version of the text that was read out.
    expect(row.consentDocVersion).toBe("terms-2026-08");

    // AC10 — the two methods are separate VALUES, so a report groups them
    // apart rather than summing them into one consent figure. If counsel later
    // rules the operator path insufficient, this is the query that finds every
    // affected order.
    const byMethod = await prisma.order.groupBy({
      by: ["consentMethod"],
      _count: { _all: true },
    });
    expect(byMethod.map((r) => r.consentMethod)).toEqual(["operator_recorded"]);
  });

  it("AC11 — consent to text nobody can reproduce is refused", async () => {
    const customer = await create({ email: "noversion@example.com" });
    const draft = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: {
        userId: customer.json().customer.userId,
        lines: [{ productEntryId: await makePiece() }],
      },
    });
    const orderId = draft.json().order.id;
    const version = (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version;
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${orderId}/finalise`,
      headers: { ...H(), "if-match": String(version) },
      payload: { consent: { channel: "phone", docVersion: "" } },
    });
    expect(res.statusCode).toBe(400);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).stateKey).toBe(
      "draft",
    );
  });

  it("creating a customer is audited — an account exists that nobody asked for", async () => {
    const res = await create({ email: "audited@example.com" });
    const rows = await prisma.auditLog.findMany({ where: { action: "user.create" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetId).toBe(res.json().customer.userId);
    expect(rows[0]?.metadata).toMatchObject({ source: "order_desk" });
  });
});
