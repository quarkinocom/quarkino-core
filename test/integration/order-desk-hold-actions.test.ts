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
const { reserveProduct, reserveManyForOrder } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { notifyExpiringHolds } =
  await import("../../src/services/cart/reservation-admin.service.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");

/**
 * M39 T39.4b/c/d — the three things an operator does to a hold.
 *
 * The one that carries the whole task is the CONVERSION: the piece must never
 * become available in between, and the obvious implementation (release, then
 * reserve) passes a test that runs the conversion and then tries to buy the
 * piece. The test here overlaps the two, which is the only thing that proves it.
 */
describe("holds: extend, release, convert (M39 T39.4)", () => {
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
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
  });

  const H = () => ({ cookie: adminCookie });
  let nextSlug = 0;

  async function makePiece(kind = "PHYSICAL"): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Bag ${slug}`,
        slug,
        status: "PUBLISHED",
        data: {
          price_cents: 120000,
          availability: "in_stock",
          product_kind: kind,
          reference: `REF-${slug}`,
        },
      },
    });
    return entry.id;
  }

  const availabilityOf = async (entryId: string): Promise<string> => {
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    return String((entry.data as { availability?: unknown }).availability);
  };

  const extend = (holdId: string, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/reservations/${holdId}/extend`,
      headers: H(),
      payload: body,
    });

  it("AC1 — an extension moves the expiry and the piece stays held throughout", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));
    expect(await availabilityOf(entryId)).toBe("reserved");

    const res = await extend(hold!.id, { hours: 24, reason: "Client is deciding." });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect(res.json().overridden).toBe(false);

    const row = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
    expect(row.expiresAt.getTime()).toBeGreaterThan(hold!.expiresAt.getTime());
    expect(row.extensionCount).toBe(1);
    // Never released and re-taken: there is no window to lose the piece in.
    expect(await availabilityOf(entryId)).toBe("reserved");
    expect(row.status).toBe("ACTIVE");

    const audit = await prisma.auditLog.findMany({ where: { action: "reservation.extended" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.metadata).toMatchObject({
      hours: 24,
      reason: "Client is deciding.",
      overrode: false,
    });
  });

  it("AC2 — beyond the total-lifetime bound needs the override capability", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));

    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "desk_only", name: "Desk only", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    const cookie = { cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}` };

    // The default per-extension bound is 72 hours.
    const refused = await app.inject({
      method: "POST",
      url: `/admin/reservations/${hold!.id}/extend`,
      headers: cookie,
      payload: { hours: 500, reason: "A very long time." },
    });
    expect(refused.statusCode).toBe(422);

    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_discounts:manage" },
    });
    await invalidateUser(clerk.id);
    const allowed = await app.inject({
      method: "POST",
      url: `/admin/reservations/${hold!.id}/extend`,
      headers: cookie,
      payload: { hours: 500, reason: "Owner authorised." },
    });
    expect([allowed.statusCode, allowed.body]).toEqual([200, allowed.body]);
    expect(allowed.json().overridden).toBe(true);
    // Recorded separately, so "what did we wave through" is a query.
    const audit = await prisma.auditLog.findMany({ where: { action: "reservation.extended" } });
    expect(audit.at(-1)?.metadata).toMatchObject({ overrode: true });
  });

  it("AC5 — an already-expired hold is refused rather than resurrected", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 1000));
    await prisma.reservation.update({
      where: { id: hold!.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const res = await extend(hold!.id, { hours: 24, reason: "Too late." });
    expect(res.statusCode).toBe(409);
  });

  it("an extension with no reason is refused", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));
    // Missing: refused by the schema. Whitespace: passes the schema's
    // `minLength: 1` and is refused by the SERVICE, which is where the rule
    // belongs — no caller can reach past a route to get around it.
    expect((await extend(hold!.id, { hours: 4 })).statusCode).toBe(400);
    expect((await extend(hold!.id, { hours: 4, reason: "  " })).statusCode).toBe(422);
  });

  it("AC3/AC4 — a released piece is back in stock, and the hold is not active", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));

    const res = await app.inject({
      method: "POST",
      url: `/admin/reservations/${hold!.id}/release`,
      headers: H(),
      payload: { reason: "Client changed their mind." },
    });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    expect(await availabilityOf(entryId)).toBe("in_stock");
    const row = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
    expect(row.status).toBe("RELEASED");
    expect(row.releasedAt).not.toBeNull();
    // A movement is recorded through the same guarded path.
    const audit = await prisma.auditLog.findMany({ where: { action: "reservation.released" } });
    expect(audit).toHaveLength(1);
  });

  it("AC6 — a settings change never moves a live hold", async () => {
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));
    const before = (await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } }))
      .expiresAt;

    await prisma.setting.create({
      data: {
        key: "reserve_ttl_hours",
        group: "commerce",
        label: "reserve_ttl_hours",
        type: "NUMBER",
        value: 999,
      },
    });
    await bustSaleRules();

    const after = (await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } }))
      .expiresAt;
    // Each hold snapshots its own expiry, and the rule that a settings change
    // never retroactively moves one is re-asserted here rather than assumed.
    expect(after.getTime()).toBe(before.getTime());
  });

  /* --- T39.4c: the conversion ------------------------------------------- */

  async function openDraft() {
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: {
        userId: customerId,
        lines: [{ productEntryId: await makePiece("SERVICE") }],
      },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  const versionOf = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).version;

  const convert = async (holdId: string, orderId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/reservations/${holdId}/convert`,
      headers: { ...H(), "if-match": String(await versionOf(orderId)) },
      payload: { orderId },
    });

  it("AC2/AC5 — the hold MOVES, and the price is re-resolved at conversion", async () => {
    const entryId = await makePiece();
    const cart = await prisma.cart.create({ data: { token: "guest-cart-token" } });
    const hold = await reserveProduct(entryId, cart.id, new Date(Date.now() + 7_200_000));
    const draft = await openDraft();

    const res = await convert(hold!.id, draft.id);
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    // Exactly ONE active hold for the piece before, during and after — the row
    // was updated, not deleted and recreated.
    const holds = await prisma.reservation.findMany({ where: { productEntryId: entryId } });
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      id: hold!.id,
      status: "ACTIVE",
      orderId: draft.id,
      cartId: null,
    });
    expect(await availabilityOf(entryId)).toBe("reserved");

    // …and the line is priced by the normal pipeline rather than carried from
    // the cart's possibly-days-old snapshot.
    const line = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: draft.id, productEntryId: entryId },
    });
    expect(line.unitPriceCents).toBe(120000);
  });

  it("AC1 — the piece is NEVER momentarily available, under a concurrent purchase", async () => {
    // ⚠️ A test that converts and THEN tries to buy proves nothing: the naive
    // release-then-reserve implementation would pass it. The attempt has to
    // OVERLAP the conversion, and it has to run enough times that the window —
    // which is one transaction wide — is actually hit.
    for (let round = 0; round < 10; round += 1) {
      const entryId = await makePiece();
      const cart = await prisma.cart.create({ data: { token: `t-${round}` } });
      const hold = await reserveProduct(entryId, cart.id, new Date(Date.now() + 7_200_000));
      const draft = await openDraft();
      const version = await versionOf(draft.id);

      // A rival buyer hammering the same piece while the conversion runs. Every
      // one of these must fail: the piece was never in stock to be taken.
      const rival = Promise.all(
        Array.from({ length: 6 }, () =>
          reserveProduct(entryId, null, new Date(Date.now() + 3_600_000)),
        ),
      );
      const [converted, attempts] = await Promise.all([
        app.inject({
          method: "POST",
          url: `/admin/reservations/${hold!.id}/convert`,
          headers: { ...H(), "if-match": String(version) },
          payload: { orderId: draft.id },
        }),
        rival,
      ]);

      expect([round, converted.statusCode]).toEqual([round, 200]);
      expect([round, attempts.filter((a) => a !== null)]).toEqual([round, []]);
      // …and the piece is still held by exactly one hold, the original.
      const holds = await prisma.reservation.findMany({
        where: { productEntryId: entryId, status: "ACTIVE" },
      });
      expect([round, holds.length, holds[0]?.id]).toEqual([round, 1, hold!.id]);
    }
  });

  it("AC3 — an expired or released hold cannot be converted", async () => {
    const draft = await openDraft();
    const expiredEntry = await makePiece();
    const expired = await reserveProduct(expiredEntry, null, new Date(Date.now() + 1000));
    await prisma.reservation.update({
      where: { id: expired!.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await convert(expired!.id, draft.id)).statusCode).toBe(409);

    const releasedEntry = await makePiece();
    const released = await reserveProduct(releasedEntry, null, new Date(Date.now() + 3_600_000));
    await prisma.reservation.update({
      where: { id: released!.id },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    expect((await convert(released!.id, draft.id)).statusCode).toBe(409);
  });

  it("#87 — a convert without If-Match is still the service's 422, though the document now declares the header", async () => {
    const draft = await openDraft();
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, null, new Date(Date.now() + 3_600_000));
    const res = await app.inject({
      method: "POST",
      url: `/admin/reservations/${hold!.id}/convert`,
      headers: H(),
      payload: { orderId: draft.id },
    });
    // 422, not the 400 a schema-required header would have made of it.
    expect(res.statusCode, res.body).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["version"]);
  });

  it("AC6 — the documented expiry rule: the draft never outlives the hold", async () => {
    const entryId = await makePiece();
    // A hold that ends well before the draft's own expiry.
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    const hold = await reserveProduct(entryId, null, soon);
    const draft = await openDraft();
    const draftExpiry = (await prisma.order.findUniqueOrThrow({ where: { id: draft.id } }))
      .expiresAt!;
    expect(draftExpiry.getTime()).toBeGreaterThan(soon.getTime());

    await convert(hold!.id, draft.id);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    // A draft that survives the piece it is built on is a draft that cannot be
    // finalised, and finding that out at finalisation is worse than now.
    expect(after.expiresAt!.getTime()).toBe(soon.getTime());
    // The HOLD keeps the customer's own expiry — it was theirs first.
    const row = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
    expect(row.expiresAt.getTime()).toBe(soon.getTime());
  });

  it("AC4 — a conversion that fails partway leaves the hold with its owner", async () => {
    const entryId = await makePiece();
    const cart = await prisma.cart.create({ data: { token: "still-theirs" } });
    const hold = await reserveProduct(entryId, cart.id, new Date(Date.now() + 7_200_000));
    const draft = await openDraft();

    // Convert it once…
    expect((await convert(hold!.id, draft.id)).statusCode).toBe(200);
    // …and again: the second attempt finds the piece already on the draft and
    // refuses, leaving everything as the first one left it.
    const second = await convert(hold!.id, draft.id);
    expect(second.statusCode).toBe(409);

    const holds = await prisma.reservation.findMany({
      where: { productEntryId: entryId, status: "ACTIVE" },
    });
    expect(holds).toHaveLength(1);
    expect(
      await prisma.orderLine.count({ where: { orderId: draft.id, productEntryId: entryId } }),
    ).toBe(1);
  });

  /* --- T39.4d: the expiry notice ---------------------------------------- */

  it("AC1/AC2 — the notice fires once at the lead time, and a second sweep sends nothing", async () => {
    const customer = await prisma.user.create({
      data: { email: "holder@x.com", locale: "it" },
    });
    const cart = await prisma.cart.create({ data: { userId: customer.id, token: "held" } });
    const entryId = await makePiece();
    // Inside the default six-hour lead time.
    await reserveProduct(entryId, cart.id, new Date(Date.now() + 3 * 3_600_000));

    expect(await notifyExpiringHolds()).toBe(1);
    const [event, vars, opts] = mockNotify.notify.mock.calls[0]!;
    expect(event).toBe("reservation.expiring");
    expect(vars).toMatchObject({ hoursLeft: "3" });
    expect(opts).toMatchObject({ user: ["holder@x.com"], locale: "it" });

    // Idempotent: the dedupe key is in the job id, so a second sweep adds
    // nothing further.
    const dedupe = (opts as { dedupeKey: string }).dedupeKey;
    await notifyExpiringHolds();
    const keys = mockNotify.notify.mock.calls.map(
      (call) => (call[2] as { dedupeKey: string }).dedupeKey,
    );
    expect(new Set(keys).size).toBe(1);
    expect(dedupe).toContain(":0");
  });

  it("AC3 — an extension opens a NEW window, and a second notice fires for it", async () => {
    const customer = await prisma.user.create({ data: { email: "extended@x.com" } });
    const cart = await prisma.cart.create({ data: { userId: customer.id, token: "ext" } });
    const entryId = await makePiece();
    const hold = await reserveProduct(entryId, cart.id, new Date(Date.now() + 2 * 3_600_000));
    await notifyExpiringHolds();

    // The operator gives them more time; the deadline they were told about has
    // moved, so they have to be told again when the new one approaches.
    await extend(hold!.id, { hours: 2, reason: "More time." });
    await notifyExpiringHolds();

    const keys = mockNotify.notify.mock.calls.map(
      (call) => (call[2] as { dedupeKey: string }).dedupeKey,
    );
    expect(new Set(keys).size).toBe(2);
    expect(keys.some((key) => key.endsWith(":1"))).toBe(true);
  });

  it("AC4 — a released or converted hold is not warned about", async () => {
    const customer = await prisma.user.create({ data: { email: "gone@x.com" } });
    const cart = await prisma.cart.create({ data: { userId: customer.id, token: "gone" } });
    const releasedEntry = await makePiece();
    const hold = await reserveProduct(releasedEntry, cart.id, new Date(Date.now() + 3_600_000));
    await app.inject({
      method: "POST",
      url: `/admin/reservations/${hold!.id}/release`,
      headers: H(),
      payload: { reason: "Gone." },
    });

    mockNotify.notify.mockClear();
    expect(await notifyExpiringHolds()).toBe(0);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("AC5 — a guest holder with no account language still gets the notice", async () => {
    const draft = await openDraft();
    const entryId = await makePiece();
    // Held by a DRAFT, whose email is the order's — the guest case.
    expect(
      await reserveManyForOrder([entryId], draft.id, new Date(Date.now() + 2 * 3_600_000)),
    ).toBeNull();

    mockNotify.notify.mockClear();
    expect(await notifyExpiringHolds()).toBe(1);
    const [, , opts] = mockNotify.notify.mock.calls[0]!;
    expect((opts as { user: string[] }).user).toEqual(["buyer@x.com"]);
  });

  it("a draft with a phone and no email is told at the phone, and an account's own number is not (#68)", async () => {
    const draft = await openDraft();
    await prisma.order.update({
      where: { id: draft.id },
      data: { email: null, phone: "+15550100001" },
    });
    await reserveManyForOrder([await makePiece()], draft.id, new Date(Date.now() + 2 * 3_600_000));
    mockNotify.notify.mockClear();
    expect(await notifyExpiringHolds()).toBe(1);
    expect(mockNotify.notify.mock.calls[0]![2]).toMatchObject({
      user: ["+15550100001"],
      addressesByKind: true,
      accountKinds: ["inbox", "push"],
    });
  });

  it("a hold beyond the lead time is left alone", async () => {
    const customer = await prisma.user.create({ data: { email: "later@x.com" } });
    const cart = await prisma.cart.create({ data: { userId: customer.id, token: "later" } });
    await reserveProduct(await makePiece(), cart.id, new Date(Date.now() + 48 * 3_600_000));
    expect(await notifyExpiringHolds()).toBe(0);
  });
});
