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
const { rootReach } = await import("../helpers/access.js");
const { orderInclude } = await import("../../src/repositories/order/order.repository.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { recomputeDraft, assertDraftVersion } =
  await import("../../src/services/order/order-desk.service.js");

/**
 * M39 T39.1i — two locks, deliberately separate.
 *
 * Quark carried ONE flag doing both jobs, which means an operator who wants to
 * freeze a price also blocks a colleague from touching the order, or the
 * reverse. The tests here are as much about that separation as about either
 * lock working.
 */
describe("the edit lock and the price lock (M39 T39.1i)", () => {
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
  const at = (version: number) => ({ ...H(), "if-match": String(version) });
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
        data: { price_cents: priceCents, availability: "in_stock", product_kind: "SERVICE" },
      },
    });
    return entry.id;
  }

  async function openDraft(prices = [100000]) {
    const ids = await Promise.all(prices.map((p) => makePiece(p)));
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: ids.map((productEntryId) => ({ productEntryId })) },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order;
  }

  const versionOf = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).version;

  const addLine = (id: string, entryId: string, version: number) =>
    app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${id}/lines`,
      headers: at(version),
      payload: { productEntryId: entryId },
    });

  it("AC2 — a successful mutation increments the version by exactly one", async () => {
    const draft = await openDraft();
    expect(draft.version).toBe(0);

    const res = await addLine(draft.id, await makePiece(50000), 0);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(await versionOf(draft.id)).toBe(1);
    expect(res.json().order.version).toBe(1);
  });

  it("a READ re-prices the draft and leaves the version alone", async () => {
    const draft = await openDraft();
    for (let i = 0; i < 3; i += 1) {
      const read = await app.inject({
        method: "GET",
        url: `/admin/orders/drafts/${draft.id}`,
        headers: H(),
      });
      expect(read.statusCode).toBe(200);
    }
    // The counter answers "has somebody else CHANGED this since I looked". A
    // recomputation nobody asked for is not somebody else.
    expect(await versionOf(draft.id)).toBe(0);
  });

  it("AC7 — the SERVICE refuses a missing version, not just the route schema", async () => {
    // The route's header schema refuses it first, which is why the HTTP test
    // below sees a 400. That means the schema is doing the work there — so the
    // rule is asserted directly at the layer that must not be bypassable, since
    // a future internal caller has no schema in front of it.
    const draft = await openDraft();
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: draft.id },
      include: orderInclude,
    });
    expect(() => assertDraftVersion(order, undefined)).toThrow();
    expect(() => assertDraftVersion(order, Number.NaN)).toThrow();
    expect(() => assertDraftVersion(order, order.version + 1)).toThrow();
    expect(() => assertDraftVersion(order, order.version)).not.toThrow();
  });

  it("AC7 — a request with no version is refused, never treated as latest", async () => {
    const draft = await openDraft();
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: H(),
      payload: { productEntryId: await makePiece(50000) },
    });
    expect(res.statusCode).toBe(400);
    expect(await versionOf(draft.id)).toBe(0);
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(1);
  });

  it("AC1 — two operators mutating the same draft: exactly one wins, every round", async () => {
    // ⚠️ Read this before changing the loop count.
    //
    // A single pair of concurrent requests does NOT discriminate. Both read the
    // version before either writes only *sometimes*; when the runtime happens
    // to serialise them, the plain read-then-compare check catches the second
    // one and the test passes even with the atomic claim removed — which is
    // exactly what happened the first time this was written.
    //
    // What makes it a real guard is REPETITION. Over enough rounds the window
    // opens, and a version claimed by anything less than a guarded conditional
    // update lets two writers through. The deterministic half of this AC is the
    // sequential stale-version test below; this is the half that catches the
    // race the sequential one structurally cannot.
    const ROUNDS = 8;
    for (let round = 0; round < ROUNDS; round += 1) {
      const draft = await openDraft();
      const [pieceA, pieceB] = [await makePiece(11000), await makePiece(22000)];

      const [first, second] = await Promise.all([
        addLine(draft.id, pieceA, 0),
        addLine(draft.id, pieceB, 0),
      ]);

      const codes = [first.statusCode, second.statusCode].sort();
      // Exactly one winner. Two 201s means both writers got through.
      expect([round, codes]).toEqual([round, [201, 409]]);

      // …and the loser's change really is not applied: one starting line plus
      // exactly one addition.
      const lines = await prisma.orderLine.count({ where: { orderId: draft.id } });
      expect([round, lines]).toEqual([round, 2]);
      expect([round, await versionOf(draft.id)]).toEqual([round, 1]);
    }
  });

  it("a stale version is refused even when nothing is in flight", async () => {
    const draft = await openDraft();
    await addLine(draft.id, await makePiece(50000), 0);
    // The operator is still looking at version 0.
    const stale = await addLine(draft.id, await makePiece(60000), 0);
    expect(stale.statusCode).toBe(409);
  });

  it("AC3 — a price-locked draft keeps its prices while tax and totals recompute", async () => {
    const entryId = await makePiece(100000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    const draft = created.json().order;

    const locked = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/price-lock`,
      headers: at(await versionOf(draft.id)),
      payload: { priceLocked: true },
    });
    expect([locked.statusCode, locked.body]).toEqual([200, locked.body]);

    // The catalogue moves under the operator.
    await prisma.entry.update({
      where: { id: entryId },
      data: { data: { price_cents: 55000, availability: "reserved", product_kind: "SERVICE" } },
    });

    const after = await recomputeDraft(draft.id, rootReach());
    // The quoted price stands…
    expect(after.subtotalCents).toBe(100000);
    expect(after.lines[0]?.unitPriceCents).toBe(100000);
    // …and the arithmetic on it still ran: net + tax is the total, at 22%.
    expect(after.netCents).toBe(81967);
    expect(after.vatCents).toBe(18033);
    expect(after.netCents + after.vatCents).toBe(after.totalCents);
  });

  it("an UNLOCKED draft follows the catalogue, which is what the lock exists to stop", async () => {
    const entryId = await makePiece(100000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    const draft = created.json().order;
    await prisma.entry.update({
      where: { id: entryId },
      data: { data: { price_cents: 55000, availability: "reserved", product_kind: "SERVICE" } },
    });
    const after = await recomputeDraft(draft.id, rootReach());
    expect(after.subtotalCents).toBe(55000);
  });

  it("AC4 — the lock protects what was quoted, not what has not been quoted yet", async () => {
    const draft = await openDraft([100000]);
    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/price-lock`,
      headers: at(await versionOf(draft.id)),
      payload: { priceLocked: true },
    });

    // A NEW line takes the current catalogue price, lock or no lock.
    const fresh = await makePiece(37000);
    const added = await addLine(draft.id, fresh, await versionOf(draft.id));
    expect([added.statusCode, added.body]).toEqual([201, added.body]);

    const row = await prisma.order.findUniqueOrThrow({
      where: { id: draft.id },
      include: { lines: { orderBy: { id: "asc" } } },
    });
    expect(row.subtotalCents).toBe(137000);
    const newLine = row.lines.find((line) => line.productEntryId === fresh);
    expect(newLine?.unitPriceCents).toBe(37000);
  });

  it("AC5 — the lock records who set it and when, and clearing it lets prices move again", async () => {
    const entryId = await makePiece(100000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    const draft = created.json().order;

    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/price-lock`,
      headers: at(await versionOf(draft.id)),
      payload: { priceLocked: true },
    });
    let row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.priceLocked).toBe(true);
    expect(row.priceLockedBy).not.toBeNull();
    expect(row.priceLockedAt).not.toBeNull();

    await prisma.entry.update({
      where: { id: entryId },
      data: { data: { price_cents: 55000, availability: "reserved", product_kind: "SERVICE" } },
    });
    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/price-lock`,
      headers: at(await versionOf(draft.id)),
      payload: { priceLocked: false },
    });
    row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.priceLocked).toBe(false);
    expect(row.priceLockedBy).toBeNull();
    expect(row.subtotalCents).toBe(55000);
  });

  it("AC6 — a locked draft finalises, and the order records that its prices were locked", async () => {
    const entryId = await makePiece(100000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    const draft = created.json().order;
    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/price-lock`,
      headers: at(await versionOf(draft.id)),
      payload: { priceLocked: true },
    });
    await prisma.entry.update({
      where: { id: entryId },
      data: { data: { price_cents: 55000, availability: "reserved", product_kind: "SERVICE" } },
    });

    const finalised = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/finalise`,
      headers: at(await versionOf(draft.id)),
      payload: { consent: { channel: "phone", docVersion: "1.0" } },
    });
    expect([finalised.statusCode, finalised.body]).toEqual([200, finalised.body]);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    // The DOCUMENTED behaviour: finalisation does NOT clear the lock. The order
    // keeps saying its prices were frozen, which is the fact an operator asked
    // afterwards ("why is this not the catalogue price?") actually needs.
    expect(row.priceLocked).toBe(true);
    expect(row.totalCents).toBe(100000);
  });

  it("the two locks are separate: a price lock does not block a colleague", async () => {
    const draft = await openDraft([100000]);
    await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/price-lock`,
      headers: at(await versionOf(draft.id)),
      payload: { priceLocked: true },
    });

    // Somebody else may still change the order — the price lock is about
    // PRICES, and conflating the two is exactly what the precedent got wrong.
    const added = await addLine(draft.id, await makePiece(20000), await versionOf(draft.id));
    expect([added.statusCode, added.body]).toEqual([201, added.body]);
  });
});
