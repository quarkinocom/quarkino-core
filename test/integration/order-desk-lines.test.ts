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
const { rootReach } = await import("../helpers/access.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { reserveProduct } = await import("../../src/repositories/cart/reservation.repository.js");
const { recomputeDraft } = await import("../../src/services/order/order-desk.service.js");

/**
 * M39 T39.1c — line management, and the invariant behind it.
 *
 * Every mutation re-runs the whole pipeline and rewrites the order's money and
 * every line's together. The invariant that buys is the one asserted hardest
 * here: the lines sum to the order, to the cent, whatever was done to them.
 */
describe("draft line management (M39 T39.1c)", () => {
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

  async function makePiece(priceCents: number): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
      },
    });
    return entry.id;
  }

  async function openDraft(entryIds: string[]) {
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: {
        userId: customerId,
        lines: entryIds.map((productEntryId) => ({ productEntryId })),
      },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  async function moneyRows(orderId: string) {
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { lines: true },
    });
    const lineNet = order.lines.reduce((sum, line) => sum + (line.netCents ?? 0), 0);
    const lineTax = order.lines.reduce((sum, line) => sum + (line.taxCents ?? 0), 0);
    return { order, lineNet, lineTax };
  }

  it("AC1 — a mutation rewrites the order and every line, and they sum to the cent", async () => {
    const a = await makePiece(120000);
    const b = await makePiece(80000);
    const draft = await openDraft([a]);

    const added = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: await M(draft.id),
      payload: { productEntryId: b },
    });
    expect([added.statusCode, added.body]).toEqual([201, added.body]);
    expect(added.json().order.lines).toHaveLength(2);

    const { order, lineNet, lineTax } = await moneyRows(draft.id);
    expect(order.subtotalCents).toBe(200000);
    expect(order.totalCents).toBe(200000);
    // No shipping and no discount yet, so the lines ARE the order.
    expect(lineNet).toBe(order.netCents);
    expect(lineTax).toBe(order.vatCents);
    expect(lineNet + lineTax).toBe(order.totalCents);
  });

  it("AC2 — a piece someone else holds is refused, and the draft is untouched", async () => {
    const a = await makePiece(120000);
    const taken = await makePiece(50000);
    const draft = await openDraft([a]);
    const before = await moneyRows(draft.id);
    expect(await reserveProduct(taken, null, new Date(Date.now() + 3_600_000))).not.toBeNull();

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: await M(draft.id),
      payload: { productEntryId: taken },
    });
    expect(res.statusCode).toBe(409);

    const after = await moneyRows(draft.id);
    expect(after.order.lines).toHaveLength(1);
    expect(after.order.totalCents).toBe(before.order.totalCents);
    expect(after.order.subtotalCents).toBe(before.order.subtotalCents);
  });

  it("AC3 — removing a line releases its hold in the same breath", async () => {
    const a = await makePiece(120000);
    const b = await makePiece(80000);
    const draft = await openDraft([a, b]);
    const line = draft.lines.find((l: { productEntryId: string }) => l.productEntryId === b);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/orders/drafts/${draft.id}/lines/${line.id}`,
      headers: await M(draft.id),
    });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: b } });
    expect((entry.data as { availability?: string }).availability).toBe("in_stock");
    const holds = await prisma.reservation.findMany({
      where: { orderId: draft.id, productEntryId: b },
    });
    expect(holds.every((hold) => hold.status !== "ACTIVE")).toBe(true);
    // …and the piece that stayed is still held.
    const kept = await prisma.entry.findUniqueOrThrow({ where: { id: a } });
    expect((kept.data as { availability?: string }).availability).toBe("reserved");

    const { order, lineNet, lineTax } = await moneyRows(draft.id);
    expect(order.subtotalCents).toBe(120000);
    expect(lineNet + lineTax).toBe(order.totalCents);
  });

  it("AC4 — a piece that goes after being added is FLAGGED, never deleted", async () => {
    const a = await makePiece(120000);
    const b = await makePiece(80000);
    const draft = await openDraft([a, b]);

    // The piece is sold out from under the draft — the shape of it being taken
    // by a channel this draft does not control.
    await prisma.entry.update({
      where: { id: b },
      data: { data: { price_cents: 80000, availability: "sold", reference: "REF-gone" } },
    });
    await prisma.productUnit.updateMany({
      where: {
        translationGroupId: (await prisma.entry.findUniqueOrThrow({ where: { id: b } }))
          .translationGroupId,
      },
      data: { availability: "sold" },
    });

    const after = await recomputeDraft(draft.id, rootReach());
    // The line is still there.
    expect(after.lines).toHaveLength(2);
    const flagged = after.lines.find((line) => line.productEntryId === b);
    expect(flagged?.unavailableAt).not.toBeNull();
    const fine = after.lines.find((line) => line.productEntryId === a);
    expect(fine?.unavailableAt).toBeNull();
  });

  it("AC5 — a failure mid-recompute leaves the draft's money exactly as it was", async () => {
    const a = await makePiece(120000);
    const draft = await openDraft([a]);
    const before = await moneyRows(draft.id);

    // A line pointing at nothing: `resolveDraftLines` refuses it before any
    // write, so the draft must be untouched.
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: await M(draft.id),
      payload: { productEntryId: "no-such-entry" },
    });
    expect(res.statusCode).toBe(422);

    const after = await moneyRows(draft.id);
    expect(after.order.totalCents).toBe(before.order.totalCents);
    expect(after.order.netCents).toBe(before.order.netCents);
    expect(after.order.vatCents).toBe(before.order.vatCents);
    expect(after.order.lines).toHaveLength(1);
  });

  it("AC6 — the shipping requirement is re-derived, not left stale", async () => {
    // A draft of one SERVICE line needs no courier…
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const service = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "restoration",
        slug: `restoration-${(nextSlug += 1)}`,
        status: "PUBLISHED",
        data: { price_cents: 30000, product_kind: "SERVICE", availability: "in_stock" },
      },
    });
    const draft = await openDraft([service.id]);
    expect((await moneyRows(draft.id)).order.deliveryType).toBe("DIGITAL");

    // …and the moment a physical piece joins it, one is needed.
    const bag = await makePiece(120000);
    const added = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: await M(draft.id),
      payload: { productEntryId: bag },
    });
    expect(added.statusCode).toBe(201);
    const { order } = await moneyRows(draft.id);
    expect(order.subtotalCents).toBe(150000);
    // No courier has been chosen yet, so no fee is charged — finalisation is
    // where the requirement becomes a refusal (T39.1f/T39.1g).
    expect(order.shippingCents).toBe(0);
  });

  it("re-prices a catalogue line from the catalogue on every recompute", async () => {
    const a = await makePiece(120000);
    const draft = await openDraft([a]);
    await prisma.entry.update({
      where: { id: a },
      data: { data: { price_cents: 99000, availability: "reserved", reference: "REF-a" } },
    });

    const after = await recomputeDraft(draft.id, rootReach());
    expect(after.subtotalCents).toBe(99000);
    expect(after.lines[0]?.netCents).toBe(81148);
  });

  it("refuses to remove the last line, which would leave an order of nothing", async () => {
    const a = await makePiece(120000);
    const draft = await openDraft([a]);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/orders/drafts/${draft.id}/lines/${draft.lines[0].id}`,
      headers: await M(draft.id),
    });
    expect(res.statusCode).toBe(409);
  });
});
