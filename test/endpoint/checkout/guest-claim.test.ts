import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { linkVerifiedAddressHistory } =
  await import("../../../src/services/notifications/history-linking.js");
const { seedShop, setSetting, guestCartWith, ADDRESS } = await import("./_fixtures.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * #277: a guest who signs in mid-checkout.
 *
 * A guest checks out and gets an unpaid order holding the piece. They sign in:
 * the merge moved the basket into the account's and deleted it, and the order
 * stayed the deleted basket's and nobody's. The account's checkout found no
 * unpaid order of its own to supersede and was refused on the piece its own
 * order held (409 `checkout.piece_unavailable`) for up to 48 hours.
 *
 * Now the merge claims the guest's unpaid orders of that basket, proved by the
 * basket's token, and the next checkout supersedes them under #275's rules.
 */
describe("POST /checkout/ — after a guest signs in, their unpaid order is the account's (#277)", () => {
  let app: FastifyInstance;
  let shop: Shop;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
  });

  let addressCounter = 0;
  const anIp = () => `198.51.100.${++addressCounter}`;
  const checkout = (cookie: string, email?: string) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: anIp(),
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        consentAccepted: true,
        ...(email ? { email } : {}),
      },
    });
  const orderIdOf = (res: { json: () => unknown }) =>
    (res.json() as { order: { id: string } }).order.id;

  /** A guest's unpaid order for one piece, then the same browser signed in. */
  async function guestThenSignedIn(slug: string) {
    const { cookie: guestCookie } = await guestCartWith(app, slug);
    const guestCart = await prisma.cart.findFirstOrThrow({
      where: { token: guestCookie.split("=")[1]! },
    });
    const first = await checkout(guestCookie, "guest@example.com");
    expect(first.statusCode, first.body.slice(0, 300)).toBe(201);
    const buyer = await asUser(app);
    return {
      guestOrderId: orderIdOf(first),
      guestCartId: guestCart.id,
      buyer,
      // The browser carries both: the session it just signed in with, and its basket.
      cookie: `${buyer.cookie}; ${guestCookie}`,
    };
  }

  it("G1 201 — the account's checkout supersedes the guest's order, and the piece is held once", async () => {
    const { guestOrderId, buyer, cookie } = await guestThenSignedIn("lamp");

    const second = await checkout(cookie);
    expect(second.statusCode, second.body.slice(0, 300)).toBe(201);
    const newId = orderIdOf(second);

    const earlier = await prisma.order.findUniqueOrThrow({
      where: { id: guestOrderId },
      include: { events: true },
    });
    expect(earlier).toMatchObject({
      userId: buyer.id,
      stateKey: "cancelled",
      cancelReason: "superseded",
    });
    expect(earlier.events.map((event) => event.type)).toContain("claimed_by_account");
    expect(await prisma.order.findUniqueOrThrow({ where: { id: newId } })).toMatchObject({
      userId: buyer.id,
      stateKey: "pending_payment",
    });
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("G2 409 — a guest order whose payment is at a gateway is claimed and named, not replaced", async () => {
    const { guestOrderId, buyer, cookie } = await guestThenSignedIn("vase");
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "test",
        amountMinor: 120_000,
        currencyCode: "EUR",
        status: "PENDING",
        relatedType: "order",
        relatedId: guestOrderId,
      },
    });

    const second = await checkout(cookie);
    expect(expectError(second, 409).key).toBe("checkout.payment_in_flight");
    expect(second.json().error.details).toMatchObject({ orderId: guestOrderId });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: guestOrderId } })).toMatchObject({
      userId: buyer.id,
      stateKey: "pending_payment",
    });
  });

  it.each([
    ["paid", { paymentStatus: "PAID" as const }],
    ["cancelled", { stateKey: "cancelled" }],
    ["of another storefront", "other-org" as const],
  ])("G3 a guest order %s is not claimed", async (_what, change) => {
    const { guestOrderId, guestCartId, cookie } = await guestThenSignedIn("bowl");
    if (change === "other-org") {
      const other = await prisma.organization.create({ data: { key: "beta", name: "Beta" } });
      await prisma.order.update({
        where: { id: guestOrderId },
        data: { organizationId: other.id },
      });
    } else {
      await prisma.order.update({ where: { id: guestOrderId }, data: change });
    }

    // The sign-in's first basket read is the merge.
    await app.inject({ method: "GET", url: "/cart", headers: { cookie }, remoteAddress: anIp() });

    // The premise: the merge ran, and the guest's basket is gone.
    expect(await prisma.cart.findUnique({ where: { id: guestCartId } })).toBeNull();
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: guestOrderId },
      include: { events: true },
    });
    expect(order.userId).toBeNull();
    expect(order.cartId).toBe(guestCartId);
    expect(order.events.map((event) => event.type)).not.toContain("claimed_by_account");
  });

  // Whose customer the buyer is by it (#222, D-013).
  const signIn = (cookie: string) =>
    app.inject({ method: "GET", url: "/cart", headers: { cookie }, remoteAddress: anIp() });
  const actedAt = async (id: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { id } })).customerActedAt;

  it("G4 the basket's token shows who placed the order: claimed unpaid, or paid and theirs by now", async () => {
    const unpaid = await guestThenSignedIn("cup");
    expect(await actedAt(unpaid.guestOrderId)).toBeNull();
    await signIn(unpaid.cookie);
    expect(await actedAt(unpaid.guestOrderId)).not.toBeNull();

    const paid = await guestThenSignedIn("plate");
    // Paid, and joined to the account by its proved address, as a sign-in does.
    await prisma.order.update({
      where: { id: paid.guestOrderId },
      data: { paymentStatus: "PAID", userId: paid.buyer.id },
    });
    await signIn(paid.cookie);
    expect(await actedAt(paid.guestOrderId)).not.toBeNull();
  });

  it("G5 🔴 an order with somebody else's address on it is never marked by the one who typed it", async () => {
    const { guestOrderId, cookie } = await guestThenSignedIn("tray");
    const stranger = await asUser(app);
    // Paid by whoever placed it, who then signs in as themselves; the address is
    // the stranger's, whose own sign-in joins the order to them afterwards.
    await prisma.order.update({
      where: { id: guestOrderId },
      data: { paymentStatus: "PAID", email: stranger.email },
    });
    await signIn(cookie);
    expect(await actedAt(guestOrderId)).toBeNull();
    await linkVerifiedAddressHistory(stranger.id, stranger.email);
    const joined = await prisma.order.findUniqueOrThrow({ where: { id: guestOrderId } });
    expect([joined.userId, joined.customerActedAt]).toEqual([stranger.id, null]);
  });
});
