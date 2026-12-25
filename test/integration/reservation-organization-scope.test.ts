import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { makePersonOf } = await import("../helpers/people.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { reserveProduct } = await import("../../src/repositories/cart/reservation.repository.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { convertHoldToDraft } = await import("../../src/services/order/order-desk.service.js");

/**
 * The hold desk works one organisation's shelf (#704).
 *
 * ## What was wrong, and it was reachable
 *
 * `GET /admin/reservations` and the extend, release and convert routes all read
 * `Reservation` with no organisation clause. Unlike #692 there was nothing dead
 * in front of them: `order_desk.list` and `order_desk.edit` are granted by
 * `order_desk:manage`, which seeded roles hold. An operator in one organisation
 * could list every organisation's holds — with the holder's **email** on each
 * row — and could extend, release or convert any of them.
 *
 * Releasing is the one that costs money rather than privacy: it puts somebody
 * else's piece back on the shelf, writes a stock movement, and the customer who
 * was promised it finds out when it sells to somebody else.
 *
 * ## Why the narrowing goes through the PIECE
 *
 * `Reservation` is declared `scoped("Cart")` and `cartId` is nullable twice
 * over — null on a hold an operator took while building a draft, and nulled
 * when a cart is deleted, which is deliberate so the hold still lists rather
 * than vanishing. A `cart` clause would hide both from the organisation that
 * owns them: a leak fixed by hiding rows from their owner. `productEntryId` is
 * NOT NULL and `Entry` carries its own organisation column.
 *
 * ## The corpus comes before the verdict
 *
 * Every case here asserts first that **the other organisation can see and act on
 * its own hold through the identical request** — same actor, same cookie, same
 * capability, only the acting organisation differs. Without that control an
 * empty fixture and a working narrowing look the same, and a refusal that is
 * really "no such row because nothing was built" reads as a security property.
 */
describe("the hold desk works one organisation's shelf (#704)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  const uid = () => Math.random().toString(36).slice(2, 10);

  let alpha: { id: string; key: string };
  let beta: { id: string; key: string };
  let cookie: string;
  let customerId: string;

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
    const taxClass = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const taxZone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: taxClass.id,
        taxZoneId: taxZone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
    await bustSaleRules();

    const a = await prisma.organization.create({ data: { key: `alpha-${uid()}`, name: "Alpha" } });
    const b = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
    alpha = { id: a.id, key: a.key };
    beta = { id: b.id, key: b.key };
    // ⚠️ Provisioned by hand, and it should not have to be (#706). Nothing in
    // `createOrganization` writes a default stock location — only the migration,
    // for organisations that existed when it ran, and a re-run of the seed. So
    // an organisation created the way this fixture creates one (which is the
    // way the API creates one) cannot take a hold at all: `reserveProduct` →
    // `recordMovement` → `defaultLocationFor` throws before any assertion here
    // is reached. Found by writing this file; filed rather than folded in.
    await prisma.stockLocation.createMany({
      data: [a.id, b.id].map((organizationId) => ({
        organizationId,
        key: "default",
        name: "Default location",
        isDefault: true,
      })),
    });

    // ONE operator, a member of both, holding the same role in each. Every
    // difference in the answers below is therefore the acting organisation and
    // cannot be a difference in who is asking or what they may do.
    const role = await prisma.role.create({
      data: { key: `desk_${uid()}`, name: "Desk", level: 30 },
    });
    await prisma.roleCapability.createMany({
      data: [
        { roleId: role.id, capability: "order_desk:manage" },
        { roleId: role.id, capability: "orders:manage" },
        { roleId: role.id, capability: "content:manage" },
      ],
    });
    const admin = await prisma.user.create({
      data: { email: `desk-${uid()}@x.com`, role: "ADMIN" },
    });
    for (const org of [a, b]) {
      await prisma.membership.create({
        data: { userId: admin.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
      });
    }
    await invalidateUser(admin.id);
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const customer = await prisma.user.create({ data: { email: `buyer-${uid()}@x.com` } });
    customerId = customer.id;
    await makePersonOf(customerId, alpha.id);
    await makePersonOf(customerId, beta.id);
  });

  const H = (organizationKey: string) => ({ cookie, "x-organization": organizationKey });

  /** A published piece on `organizationId`'s shelf. */
  async function piece(organizationId: string) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${uid()}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        organizationId,
        title: `Bag ${slug}`,
        slug,
        status: "PUBLISHED",
        data: {
          price_cents: 120000,
          availability: "in_stock",
          product_kind: "PHYSICAL",
          reference: `REF-${slug}`,
        },
      },
    });
    return entry.id;
  }

  /** A guest hold on a piece belonging to `organizationId`. */
  async function hold(organizationId: string) {
    const entryId = await piece(organizationId);
    const cart = await prisma.cart.create({ data: { token: `guest-${uid()}` } });
    const created = await reserveProduct(entryId, cart.id, new Date(Date.now() + 7_200_000));
    return { id: created!.id, entryId, cartId: cart.id };
  }

  async function twoShelves() {
    return { onAlpha: await hold(alpha.id), onBeta: await hold(beta.id) };
  }

  interface HoldList {
    holds?: { id: string }[];
    total?: number;
  }

  const list = (organizationKey: string) =>
    app.inject({ method: "GET", url: "/admin/reservations", headers: H(organizationKey) });

  /* --- the list ---------------------------------------------------------- */

  it("🔒 lists one organisation's holds, and the same request lists the other's", async () => {
    const { onAlpha, onBeta } = await twoShelves();

    // THE CONTROL, first: the identical request answers with Beta's hold when
    // it acts as Beta. Both rows exist and both are listable; what follows is
    // therefore a narrowing rather than an empty table.
    const fromBeta = await list(beta.key);
    expect([fromBeta.statusCode, fromBeta.body]).toEqual([200, fromBeta.body]);
    expect((fromBeta.json() as HoldList).holds?.map((h) => h.id)).toEqual([onBeta.id]);
    expect((fromBeta.json() as HoldList).total).toBe(1);

    const fromAlpha = await list(alpha.key);
    expect((fromAlpha.json() as HoldList).holds?.map((h) => h.id)).toEqual([onAlpha.id]);
    // The TOTAL moves with the page. A narrowed page beside a global count
    // still says how many holds the other shop is running.
    expect((fromAlpha.json() as HoldList).total).toBe(1);
  });

  it("🔒 a status filter narrows inside the organisation rather than beside it", async () => {
    const { onAlpha, onBeta } = await twoShelves();
    // Both holds are ACTIVE and neither has expired, so `?status=active`
    // matches both rows — anything beyond Alpha's would be the filter having
    // replaced the organisation clause instead of narrowing within it.
    const res = await app.inject({
      method: "GET",
      url: "/admin/reservations?status=active&pageSize=50",
      headers: H(alpha.key),
    });
    expect((res.json() as HoldList).holds?.map((h) => h.id)).toEqual([onAlpha.id]);
    expect((res.json() as HoldList).holds?.map((h) => h.id)).not.toContain(onBeta.id);
  });

  /* --- the three mutations ----------------------------------------------- */

  it("🔒 refuses to extend another organisation's hold, and moves nothing", async () => {
    const { onBeta } = await twoShelves();
    const before = await prisma.reservation.findUniqueOrThrow({ where: { id: onBeta.id } });

    const refused = await app.inject({
      method: "POST",
      url: `/admin/reservations/${onBeta.id}/extend`,
      headers: H(alpha.key),
      payload: { hours: 2, reason: "a stranger's judgement" },
    });
    // 404, not 403: a 403 would confirm that the hold exists and that another
    // shop is holding the piece, which is the fact worth hiding.
    expect(refused.statusCode).toBe(404);

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: onBeta.id } });
    expect(after.expiresAt.getTime()).toBe(before.expiresAt.getTime());
    expect(after.extensionCount).toBe(before.extensionCount);

    // The control, last: Beta's own operator extends it through the same route.
    const allowed = await app.inject({
      method: "POST",
      url: `/admin/reservations/${onBeta.id}/extend`,
      headers: H(beta.key),
      payload: { hours: 2, reason: "the customer is deciding" },
    });
    expect([allowed.statusCode, allowed.body]).toEqual([200, allowed.body]);
  });

  it("🔒 refuses to release another organisation's hold — no release, no movement", async () => {
    const { onBeta } = await twoShelves();

    const refused = await app.inject({
      method: "POST",
      url: `/admin/reservations/${onBeta.id}/release`,
      headers: H(alpha.key),
      payload: { reason: "not mine to give away" },
    });
    expect(refused.statusCode).toBe(404);

    // Three assertions rather than one, because a refusal that still ran half
    // the work is the failure this exists to catch. Releasing is the expensive
    // direction: the piece goes back on the shelf and the customer who was
    // promised it finds out when somebody else buys it.
    //
    // A fourth — "no `stock_movement` row was written" — was drafted and then
    // DELETED, because it passed for the wrong reason. A release moves the
    // unit's availability and files no movement: quantity is what the ledger
    // counts, and an exclusive unit's quantity does not change when a hold is
    // taken or given back. The two rows on the table came from creating the
    // implicit units. Asserting zero movements would have been a statement
    // about the fixture wearing a security property's clothes.
    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: onBeta.id } });
    expect(after.status).toBe("ACTIVE");
    expect(after.releasedAt).toBeNull();
    const unit = await prisma.productUnit.findFirstOrThrow({
      where: { id: after.productUnitId },
    });
    expect(unit.availability).toBe("reserved");

    // The control: Beta's operator releases its own, and all three move.
    const allowed = await app.inject({
      method: "POST",
      url: `/admin/reservations/${onBeta.id}/release`,
      headers: H(beta.key),
      payload: { reason: "the customer passed" },
    });
    expect([allowed.statusCode, allowed.body]).toEqual([200, allowed.body]);
    const released = await prisma.reservation.findUniqueOrThrow({ where: { id: onBeta.id } });
    expect(released.status).toBe("RELEASED");
    // ... and the piece really did go back on the shelf, which is what makes
    // the three assertions above statements about the refusal rather than about
    // a route that never releases anything.
    const freed = await prisma.productUnit.findFirstOrThrow({ where: { id: after.productUnitId } });
    expect(freed.availability).toBe("in_stock");
  });

  it("🔒 refuses to convert another organisation's hold onto this one's draft", async () => {
    const { onBeta } = await twoShelves();

    // A draft on ALPHA's desk, built through the route an operator would use.
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(alpha.key),
      payload: { userId: customerId, lines: [{ productEntryId: await piece(alpha.id) }] },
    });
    expect([created.statusCode, created.body]).toEqual([201, created.body]);
    const draftId = (created.json() as { order: { id: string } }).order.id;
    const linesBefore = await prisma.orderLine.count({ where: { orderId: draftId } });

    // At the service rather than through the route, so the 404 is unambiguously
    // the hold's organisation and not the `if-match` version handshake in front
    // of it — the route's own control is already covered by M39's tests.
    const version = (await prisma.order.findUniqueOrThrow({ where: { id: draftId } })).version;
    await expect(
      convertHoldToDraft(
        onBeta.id,
        draftId,
        { organizationId: alpha.id, orgScope: "own_org" },
        { organizationId: alpha.id, orgScope: "own_org" },
        version,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });

    // The hold did not move, and the draft did not gain a line it has no claim
    // to. This is the one surface where a leak is a WRITE across the boundary.
    const untouched = await prisma.reservation.findUniqueOrThrow({ where: { id: onBeta.id } });
    expect(untouched.orderId).toBeNull();
    expect(untouched.cartId).toBe(onBeta.cartId);
    expect(await prisma.orderLine.count({ where: { orderId: draftId } })).toBe(linesBefore);

    // The control, and it was missing until a sabotage went looking for it.
    // Narrowing through `cart` instead of `productEntry` — the plausible wrong
    // fix, which hides draft-held and orphaned holds from their owner — left
    // every assertion above passing, because "refused" and "found nothing" are
    // the same 404. Only Beta succeeding on its own hold separates them.
    const betaDraft = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(beta.key),
      payload: { userId: customerId, lines: [{ productEntryId: await piece(beta.id) }] },
    });
    expect([betaDraft.statusCode, betaDraft.body]).toEqual([201, betaDraft.body]);
    const betaDraftId = (betaDraft.json() as { order: { id: string } }).order.id;
    const betaVersion = (await prisma.order.findUniqueOrThrow({ where: { id: betaDraftId } }))
      .version;
    await convertHoldToDraft(
      onBeta.id,
      betaDraftId,
      { organizationId: beta.id, orgScope: "own_org" },
      { organizationId: beta.id, orgScope: "own_org" },
      betaVersion,
    );
    const moved = await prisma.reservation.findUniqueOrThrow({ where: { id: onBeta.id } });
    expect(moved.orderId).toBe(betaDraftId);
    expect(moved.cartId).toBeNull();
  });
});
