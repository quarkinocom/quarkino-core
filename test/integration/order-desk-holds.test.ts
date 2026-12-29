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
const { reserveManyForOrder, reserveProduct } =
  await import("../../src/repositories/cart/reservation.repository.js");

/**
 * M39 T39.4a — the operator hold list.
 *
 * A hold is a sales conversation and there was no way to see one. The feature
 * is small; the control is not, and it is what most of this file tests: the
 * guest cart token is a bearer credential for that cart, and an admin list that
 * hands it out is worse than no list at all.
 */
describe("the operator hold list (M39 T39.4a)", () => {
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
    await bustCurrencyCache();
    await bustSaleRules();
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  let nextSlug = 0;

  async function makePiece(reference: string): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Bag ${reference}`,
        slug,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock", reference },
      },
    });
    return entry.id;
  }

  const list = (query = "") =>
    app.inject({ method: "GET", url: `/admin/reservations${query}`, headers: H() });

  it("AC1 — shows the piece, the holder, the expiry and the time left", async () => {
    const piece = await makePiece("REF-1");
    const cart = await prisma.cart.create({ data: {} });
    await reserveProduct(piece, cart.id, new Date(Date.now() + 3_600_000));

    const res = await list();
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const [hold] = res.json().holds;
    expect(hold).toMatchObject({
      productEntryId: piece,
      title: "Bag REF-1",
      reference: "REF-1",
      status: "ACTIVE",
      holder: { kind: "guest" },
    });
    // Computed server-side, so two clocks cannot disagree about whether an
    // operator still has time to promise it.
    expect(hold.remainingSeconds).toBeGreaterThan(3500);
    expect(hold.remainingSeconds).toBeLessThanOrEqual(3600);
  });

  it("AC1 — sorts by expiry in both directions", async () => {
    const soon = await makePiece("REF-SOON");
    const later = await makePiece("REF-LATER");
    await reserveProduct(soon, null, new Date(Date.now() + 600_000));
    await reserveProduct(later, null, new Date(Date.now() + 7_200_000));

    const ascending = (await list("?sort=expiry")).json().holds;
    expect(ascending.map((h: { reference: string }) => h.reference)).toEqual([
      "REF-SOON",
      "REF-LATER",
    ]);
    const descending = (await list("?sort=-expiry")).json().holds;
    expect(descending.map((h: { reference: string }) => h.reference)).toEqual([
      "REF-LATER",
      "REF-SOON",
    ]);
  });

  it("🔴 a placed order's hold is still held past its draft's date, and says it is an order's (#348)", async () => {
    const past = new Date(Date.now() - 3_600_000);
    const order = (n: string, expiresAt: Date | null, stateKey: string) =>
      prisma.order.create({
        data: {
          orderNumber: n,
          email: `${n}@x.com`,
          subtotalCents: 100,
          totalCents: 100,
          netCents: 100,
          vatCents: 0,
          stateKey,
          expiresAt,
        },
      });
    // Finalised and unpaid, and a draft whose time has passed.
    const placed = await order("O-1", null, "pending_payment");
    const draft = await order("D-1", past, "draft");
    const [held, lapsed] = [await makePiece("REF-ORDER"), await makePiece("REF-DRAFT")];
    await reserveManyForOrder([held], placed.id, past);
    await reserveManyForOrder([lapsed], draft.id, past);

    const shown = async (status: string) =>
      (
        (await list(`?status=${status}`)).json().holds as {
          reference: string;
          remainingSeconds: number | null;
          holder: { kind: string; orderId: string };
        }[]
      ).map((hold) => [hold.reference, hold.holder.kind, hold.remainingSeconds]);
    expect(await shown("active")).toEqual([["REF-ORDER", "order", null]]);
    expect(await shown("expiring")).toEqual([["REF-DRAFT", "draft", 0]]);
  });

  it("🔴 by expiry a placed order's hold, which has no end, is last either way and on every page (#358)", async () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    const placed = await prisma.order.create({
      data: {
        orderNumber: "O-2",
        email: "o2@x.com",
        subtotalCents: 100,
        totalCents: 100,
        netCents: 100,
        vatCents: 0,
        stateKey: "pending_payment",
        expiresAt: null,
      },
    });
    const [endless, soon, later] = [
      await makePiece("REF-ENDLESS"),
      await makePiece("REF-SOON"),
      await makePiece("REF-LATER"),
    ];
    await reserveManyForOrder([endless], placed.id, at(-60));
    await reserveProduct(soon, null, at(10));
    await reserveProduct(later, null, at(120));
    const shown = async (query: string) =>
      (await list(query)).json().holds.map((h: { reference: string }) => h.reference);
    expect(await shown("")).toEqual(["REF-SOON", "REF-LATER", "REF-ENDLESS"]);
    expect(await shown("?sort=-expiry")).toEqual(["REF-LATER", "REF-SOON", "REF-ENDLESS"]);
    expect(await shown("?pageSize=2")).toEqual(["REF-SOON", "REF-LATER"]);
    expect(await shown("?pageSize=2&page=2")).toEqual(["REF-ENDLESS"]);
    expect(await shown("?pageSize=1&page=3")).toEqual(["REF-ENDLESS"]);
    expect(await shown("?pageSize=1&page=4")).toEqual([]);
  });

  it("AC2 — a guest holder is identified WITHOUT the cart token", async () => {
    const piece = await makePiece("REF-GUEST");
    // An explicit, recognisable token, so the assertion below is about the
    // token actually being kept out rather than about it being absent anyway.
    const cart = await prisma.cart.create({ data: { token: "guest-token-do-not-leak" } });
    await reserveProduct(piece, cart.id, new Date(Date.now() + 3_600_000));

    const res = await list();
    const body = res.body;
    // The token is a bearer credential for that cart. It must not be in the
    // payload in any form, under any key.
    expect(cart.token).toBe("guest-token-do-not-leak");
    expect(body).not.toContain(cart.token);
    const [hold] = res.json().holds;
    expect(hold.holder).toEqual({
      kind: "guest",
      userId: null,
      name: null,
      email: null,
      phone: null,
      orderId: null,
    });
  });

  it("🔴 #349: says since when, how often it was extended, and who holds it, by name and number", async () => {
    const customer = await prisma.user.create({
      data: {
        email: "nadia@x.com",
        phone: "+989120000001",
        firstName: "Nadia",
        lastName: "Rossi",
      },
    });
    const cart = await prisma.cart.create({ data: { userId: customer.id } });
    await reserveProduct(await makePiece("REF-N1"), cart.id, new Date(Date.now() + 3_600_000));
    const since = new Date(Date.now() - 86_400_000);
    await prisma.reservation.updateMany({ data: { heldSince: since } });

    const [hold] = (await list()).json().holds;
    expect(hold).toMatchObject({
      heldSince: since.toISOString(),
      extensionCount: 0,
      holder: { kind: "customer", name: "Nadia Rossi", phone: "+989120000001" },
    });
    const extended = await app.inject({
      method: "POST",
      url: `/admin/reservations/${hold.id}/extend`,
      headers: H(),
      payload: { hours: 2, reason: "asked by phone" },
    });
    expect(extended.statusCode, extended.body).toBe(200);
    expect((await list()).json().holds[0]).toMatchObject({
      heldSince: since.toISOString(),
      extensionCount: 1,
    });

    // An order's hold: the name on its address, and its own number.
    const order = await prisma.order.create({
      data: {
        orderNumber: "ORD-N2",
        email: "buyer@x.com",
        phone: "+989120000002",
        shipTo: { firstName: "Omid", lastName: "Karimi" },
        subtotalCents: 1,
        totalCents: 1,
        netCents: 1,
        vatCents: 0,
        stateKey: "pending_payment",
      },
    });
    await prisma.reservation.updateMany({ data: { orderId: order.id, cartId: null } });
    expect((await list()).json().holds[0].holder).toEqual({
      kind: "order",
      userId: null,
      name: "Omid Karimi",
      email: "buyer@x.com",
      phone: "+989120000002",
      orderId: order.id,
    });
  });

  it("names a signed-in holder, and a draft that is holding a piece", async () => {
    const customer = await prisma.user.create({ data: { email: "giulia@x.com" } });
    const owned = await makePiece("REF-OWNED");
    const cart = await prisma.cart.create({ data: { userId: customer.id } });
    await reserveProduct(owned, cart.id, new Date(Date.now() + 3_600_000));

    const forDraft = await makePiece("REF-DRAFT");
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customer.id, lines: [{ productEntryId: forDraft }] },
    });
    expect([created.statusCode, created.body]).toEqual([201, created.body]);

    const holds = (await list()).json().holds;
    const byReference = new Map(
      holds.map((h: { reference: string; holder: Record<string, unknown> }) => [
        h.reference,
        h.holder,
      ]),
    );
    expect(byReference.get("REF-OWNED")).toMatchObject({
      kind: "customer",
      userId: customer.id,
      email: "giulia@x.com",
    });
    expect(byReference.get("REF-DRAFT")).toMatchObject({
      kind: "draft",
      orderId: created.json().order.id,
    });
  });

  it("AC3 — a hold whose cart was deleted still lists, marked orphaned", async () => {
    const piece = await makePiece("REF-ORPHAN");
    const cart = await prisma.cart.create({ data: {} });
    await reserveProduct(piece, cart.id, new Date(Date.now() + 3_600_000));
    // `cartId` is nulled by design when a cart goes; the hold still expires, so
    // dropping it from the list would leave a held piece nobody can explain.
    await prisma.cart.delete({ where: { id: cart.id } });

    const holds = (await list()).json().holds;
    expect(holds).toHaveLength(1);
    expect(holds[0].holder.kind).toBe("orphaned");
  });

  it("AC6 — expired holds are out of the active list and reachable by filter", async () => {
    const live = await makePiece("REF-LIVE");
    const stale = await makePiece("REF-STALE");
    await reserveProduct(live, null, new Date(Date.now() + 3_600_000));
    const staleHold = await reserveProduct(stale, null, new Date(Date.now() + 1000));
    await prisma.reservation.update({
      where: { id: staleHold!.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const active = (await list()).json().holds;
    expect(active.map((h: { reference: string }) => h.reference)).toEqual(["REF-LIVE"]);

    const expiring = (await list("?status=expiring")).json().holds;
    expect(expiring.map((h: { reference: string }) => h.reference)).toEqual(["REF-STALE"]);
    expect(expiring[0].remainingSeconds).toBe(0);

    expect((await list("?status=all")).json().total).toBe(2);
  });

  it("AC4 — an operator without the desk capability is refused", async () => {
    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "clerk", name: "Clerk", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "orders:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });

    const res = await app.inject({
      method: "GET",
      url: "/admin/reservations",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
