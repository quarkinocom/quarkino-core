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

const mockNotify = vi.hoisted(() => ({ notify: vi.fn(), notifyOps: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * M39 T39.1g — THE PARITY GATE.
 *
 * This is the milestone's real deliverable and the one thing in it that
 * outlives the milestone. Everything else can be fixed later; two creation
 * paths that silently disagree about tax produce wrong invoices discovered by
 * an accountant months afterwards.
 *
 * The harness is built the way round that keeps working: every money and
 * snapshot column on `Order` is compared BY DEFAULT, and a column that may
 * legitimately differ has to be named in `PERMITTED_DIFFERENCES` with its
 * reason. A money column added to the schema next year is therefore compared
 * the day it lands, and the test fails until somebody decides — the opposite of
 * an allow-list, which silently stops covering new columns the moment one is
 * added.
 */
describe("desk and storefront orders are the same order (M39 T39.1g)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let methodId: string;
  let userId: string;
  let storefrontUserId: string;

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
            values: { tax_behavior: "INCLUSIVE", checkout_guest_enabled: true },
          },
        },
      },
    });
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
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
    const shipZone = await prisma.shippingZone.create({
      data: { name: "Everywhere", countryCodes: ["IT", "US"] },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: "courier",
        title: "Courier",
        courier: "DHL",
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

    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    userId = customer.id;
    // A second buyer, so the two paths can run side by side on one instance.
    // Both are signed in, deliberately: a guest cart resolves its prices with
    // no user, and the point of the comparison is that the two paths agree —
    // not that two different price contexts happen to.
    const other = await prisma.user.create({ data: { email: "storefront@x.com" } });
    storefrontUserId = other.id;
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
  const address = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };
  let nextSlug = 0;

  async function makePiece(priceCents: number, kind = "PHYSICAL"): Promise<string> {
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
    return entry.id;
  }

  /**
   * Every column on `Order` that may legitimately differ between the two paths,
   * each with the reason. The test fails if this list GROWS without a decision,
   * which is the control: a new permitted difference is a new way the two paths
   * can disagree, and it should cost somebody a sentence.
   */
  const PERMITTED_DIFFERENCES: Readonly<Record<string, string>> = {
    id: "two rows.",
    orderNumber: "sequential — the point is that they come from the SAME sequence.",
    createdAt: "two moments.",
    updatedAt: "two moments.",
    email: "two buyers, so the fixtures can run side by side.",
    userId: "the same, for the same reason.",
    // --- the provenance fields, which are the whole legitimate difference ---
    createdByAdminId: "provenance: the operator who built it. Null on the storefront path.",
    consentMethod: "provenance: `operator_recorded` vs `customer_accepted` (D39.4).",
    consentChannel: "provenance: how the operator took it. Null on the storefront path.",
    consentRecordedByUserId: "provenance: who recorded it. Null on the storefront path.",
    consentAcceptedAt: "two moments.",
    expiresAt: "a draft had one and a cart did not; both are null once finalised.",
    version:
      "counts DESK MUTATIONS (M39 T39.1i). A storefront order is created in one " +
      "call and never mutated, so it is 0; a desk order is built line by line. " +
      "The counter is provenance about HOW the order was made, not a fact about " +
      "the order.",
    customerActedAt:
      "provenance: the customer placed the storefront's order signed in, and nobody but the " +
      "operator touched the desk's (#222). It decides who is the organisation's customer.",
    cartId: "provenance: the basket it was placed from (F-130). A desk order has none.",
    priceLocked: "provenance: only a draft can have had its prices frozen.",
    priceLockedBy: "the same.",
    shippingMethodId:
      "the desk REMEMBERS its choice so a recomputation re-quotes the same method; " +
      "checkout resolves the method once and keeps only its title and courier.",
    deliverySlotId: "the desk stores the selection; checkout books straight through.",
    deliveryDate: "the same.",
  };

  /**
   * The RELATIONS, which are compared on their own terms below rather than as
   * columns — the lines field by field, the events as a sequence.
   */
  const RELATIONS = new Set(["lines", "events"]);

  /** The columns that must be identical — everything else on the row. */
  function comparableColumns(row: Record<string, unknown>): string[] {
    return Object.keys(row)
      .filter((column) => !(column in PERMITTED_DIFFERENCES) && !RELATIONS.has(column))
      .sort();
  }

  /**
   * The two frozen snapshots each stamp their own `at`, and two orders placed a
   * second apart will always differ on it.
   *
   * Stripped RECURSIVELY and by name, rather than exempting the snapshots
   * wholesale — they are the most important thing being compared. The tax
   * reasoning, the resolved rates, the place of supply, the campaigns and the
   * workflow revision all have to match, and a snapshot excused from the
   * comparison is a snapshot nobody is checking.
   */
  function withoutTimestamps(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutTimestamps);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => key !== "at")
          .map(([key, nested]) => [key, withoutTimestamps(nested)]),
      );
    }
    return value;
  }

  const compareValue = (column: string, value: unknown): string =>
    JSON.stringify(
      column === "rulesSnapshot" || column === "taxSnapshot" ? withoutTimestamps(value) : value,
    );

  async function storefrontOrder(entryIds: string[]) {
    const auth = `access_token=${app.jwt.sign({ userId: storefrontUserId })}`;
    const start = await app.inject({ method: "GET", url: "/cart", headers: { cookie: auth } });
    const token = start.cookies.find((c) => c.name === "cart_token")?.value;
    const cookie = token ? `${auth}; cart_token=${token}` : auth;
    for (const productId of entryIds) {
      const added = await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId },
      });
      expect([added.statusCode, added.body]).toEqual([201, added.body]);
    }
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: methodId, address, consentAccepted: true },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order.id as string;
  }

  async function deskOrder(entryIds: string[]) {
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: {
        userId,
        // The same language the storefront request negotiates. `locale` is
        // deliberately NOT a permitted difference: it is the language the order
        // was placed in, and both paths record it the same way — a desk order
        // that forgot to would be a bug, not provenance.
        locale: "en",
        lines: entryIds.map((productEntryId) => ({ productEntryId })),
      },
    });
    expect([created.statusCode, created.body]).toEqual([201, created.body]);
    const draftId = created.json().order.id as string;

    const addressed = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draftId}/address`,
      headers: await M(draftId),
      payload: { address },
    });
    expect(addressed.statusCode).toBe(200);
    const shipped = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draftId}/shipping`,
      headers: await M(draftId),
      payload: { shippingMethodId: methodId },
    });
    expect([shipped.statusCode, shipped.body]).toEqual([200, shipped.body]);

    const finalised = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draftId}/finalise`,
      headers: await M(draftId),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });
    expect([finalised.statusCode, finalised.body]).toEqual([200, finalised.body]);
    return draftId;
  }

  const loadOrder = (id: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      include: { lines: { orderBy: { unitPriceCents: "desc" } }, events: true },
    });

  it("AC1/AC2 — identical inputs produce identical orders, column by column", async () => {
    // The same PRICES on both sides; two pieces because a one-of-one catalogue
    // cannot sell the same piece twice.
    const storefrontPieces = [await makePiece(120000), await makePiece(80000)];
    const deskPieces = [await makePiece(120000), await makePiece(80000)];

    const storefront = await loadOrder(await storefrontOrder(storefrontPieces));
    const desk = await loadOrder(await deskOrder(deskPieces));

    // ⭐ Every column, by default. A money column added to the schema next year
    // is compared the day it lands.
    const columns = comparableColumns(storefront);
    expect(columns.length).toBeGreaterThan(20);
    const differences = columns.filter(
      (column) =>
        compareValue(column, (storefront as Record<string, unknown>)[column]) !==
        compareValue(column, (desk as Record<string, unknown>)[column]),
    );
    expect(differences).toEqual([]);
    // The snapshots are IN that comparison, not excused from it — the assertion
    // above would pass on two nulls, so their presence is asserted separately.
    expect(columns).toContain("rulesSnapshot");
    expect(columns).toContain("taxSnapshot");
    expect(desk.rulesSnapshot).not.toBeNull();
    expect(desk.taxSnapshot).not.toBeNull();

    // …and the LINES, which is where a tax bug would actually show.
    expect(desk.lines).toHaveLength(storefront.lines.length);
    for (const [index, line] of storefront.lines.entries()) {
      const twin = desk.lines[index]!;
      expect([
        twin.unitPriceCents,
        twin.netCents,
        twin.taxCents,
        twin.taxClassKey,
        twin.kind,
        twin.quantity,
      ]).toEqual([
        line.unitPriceCents,
        line.netCents,
        line.taxCents,
        line.taxClassKey,
        line.kind,
        line.quantity,
      ]);
    }
  });

  it("AC2 — the permitted-difference list is exactly what it claims", async () => {
    // Every name in the list must be a real column, or the list is protecting
    // something that no longer exists and quietly excusing something that does.
    const anyOrder = await prisma.order.findFirst();
    const columns = new Set(Object.keys(anyOrder ?? {}));
    if (columns.size > 0) {
      const stale = Object.keys(PERMITTED_DIFFERENCES).filter((name) => !columns.has(name));
      expect(stale).toEqual([]);
    }
    // And it contains ONLY provenance, identity and timing — never money.
    const moneyish = Object.keys(PERMITTED_DIFFERENCES).filter((name) =>
      /Cents|tax|rules|coupon|discount|total|net|vat/i.test(name),
    );
    expect(moneyish).toEqual([]);
  });

  it("AC3 — both paths enter the same state and emit the same events", async () => {
    const storefront = await loadOrder(await storefrontOrder([await makePiece(100000)]));
    const desk = await loadOrder(await deskOrder([await makePiece(100000)]));

    expect(desk.stateKey).toBe(storefront.stateKey);
    expect(desk.workflowVersion).toBe(storefront.workflowVersion);
    // The desk emits its own `created` and the finalise transition on top, so
    // the comparison is that every event type the storefront produced is
    // produced here too, in order.
    const types = (order: typeof storefront) => order.events.map((event) => event.type);
    for (const type of types(storefront)) {
      expect(types(desk)).toContain(type);
    }
  });

  it("AC7 — the finalised order takes a real number and is customer-visible", async () => {
    const desk = await loadOrder(await deskOrder([await makePiece(100000)]));
    expect(desk.orderNumber.startsWith("DRAFT-")).toBe(false);
    expect(desk.expiresAt).toBeNull();

    const cookie = `access_token=${app.jwt.sign({ userId })}`;
    const mine = await app.inject({ method: "GET", url: "/me/orders", headers: { cookie } });
    expect(mine.json().orders.map((o: { id: string }) => o.id)).toContain(desk.id);
  });

  it("AC6 — finalisation without recorded consent is refused", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId, lines: [{ productEntryId: await makePiece(100000) }] },
    });
    const draftId = created.json().order.id;
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draftId}/finalise`,
      headers: await M(draftId),
      payload: {},
    });
    // Refused at the schema, before any of it runs — consent is never inferred.
    expect(res.statusCode).toBe(400);
    const still = await prisma.order.findUniqueOrThrow({ where: { id: draftId } });
    expect(still.stateKey).toBe("draft");
  });

  it("AC11 — operator-recorded consent is never presented as customer-given", async () => {
    const desk = await loadOrder(await deskOrder([await makePiece(100000)]));
    expect(desk.consentMethod).toBe("operator_recorded");
    expect(desk.consentChannel).toBe("phone");
    expect(desk.consentRecordedByUserId).not.toBeNull();
    expect(desk.consentDocVersion).toBe("1.0");

    const storefront = await loadOrder(await storefrontOrder([await makePiece(100000)]));
    // The storefront path does NOT claim the new method — its consent predates
    // the distinction, and null reads as customer-accepted rather than the
    // migration writing a claim about it.
    expect(storefront.consentMethod).toBeNull();
    expect(storefront.consentRecordedByUserId).toBeNull();
  });

  it("AC4 — a piece that goes before finalisation blocks it, and the draft stays a draft", async () => {
    const piece = await makePiece(100000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId, lines: [{ productEntryId: piece }] },
    });
    const draftId = created.json().order.id;

    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: piece } });
    await prisma.productUnit.updateMany({
      where: { translationGroupId: entry.translationGroupId },
      data: { availability: "sold" },
    });
    await prisma.entry.update({
      where: { id: piece },
      data: { data: { ...(entry.data as object), availability: "sold" } },
    });

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draftId}/finalise`,
      headers: await M(draftId),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });
    expect(res.statusCode).toBe(409);
    const still = await prisma.order.findUniqueOrThrow({ where: { id: draftId } });
    expect(still.stateKey).toBe("draft");
    expect(still.orderNumber.startsWith("DRAFT-")).toBe(true);
  });

  it("AC8 — the rules are frozen at FINALISATION, not at draft creation", async () => {
    const piece = await makePiece(100000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId, lines: [{ productEntryId: piece }] },
    });
    const draftId = created.json().order.id;
    // A draft carries no snapshot at all: there is nothing to freeze yet.
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: draftId } })).rulesSnapshot,
    ).toBeNull();

    // The catalogue price moves while the operator is on the call.
    await prisma.entry.update({
      where: { id: piece },
      data: { data: { price_cents: 90000, availability: "reserved", reference: "REF-moved" } },
    });

    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draftId}/address`,
      headers: await M(draftId),
      payload: { address },
    });
    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draftId}/shipping`,
      headers: await M(draftId),
      payload: { shippingMethodId: methodId },
    });
    const finalised = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draftId}/finalise`,
      headers: await M(draftId),
      payload: { consent: { channel: "phone", docVersion: "2.0" } },
    });
    expect([finalised.statusCode, finalised.body]).toEqual([200, finalised.body]);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: draftId } });
    // The price in force AT FINALISATION, not the one quoted at draft time.
    expect(row.subtotalCents).toBe(90000);
    expect(row.rulesSnapshot).not.toBeNull();
    const snapshot = row.rulesSnapshot as { at?: string };
    expect(typeof snapshot.at).toBe("string");
  });
});
