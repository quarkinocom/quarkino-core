import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #1083 — a checkout whose cart hold list is EMPTY claims nothing.
 *
 * #863 made the cart's holds the thing a checkout claims: read the ids, then
 * move each one inside the order's transaction, where `transferHoldToOrder`
 * matches only a hold this cart is STILL holding. A second checkout finds the
 * hold already moved, gets nothing back, and the whole order rolls back.
 *
 * Unless the list is empty. Then the loop body never runs, no conditional write
 * is attempted, and the order commits — the checkout that claimed NOTHING is
 * indistinguishable from the one that claimed everything it asked for.
 *
 * ## The interleaving, and why it has to be forced
 *
 * The window is between two statements that are far apart:
 *
 *  1. `holdCartForCheckout` deliberately keeps a piece **this same cart**
 *     already holds, so that a retried checkout does not lose its own hold.
 *     Every concurrent caller therefore gets past it.
 *  2. `listCartHoldIds` runs later. A caller reaching it after the winner's
 *     transfer has committed sees `cartId = null` and gets `[]`.
 *
 * Eight callers fired together all read before any of them commits, so the
 * scenario in `create.test.ts` passes on its own — and failed once in a
 * full-suite gate run, where the load spread them out. Staggering them by
 * 0–420 ms produced **four** orders for a one-of-one piece.
 *
 * So this file does not fire callers and hope. It blocks the loser inside the
 * gap and lets the winner finish first, which is exactly the position a real
 * loser is in, and is the same state on every run.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

/**
 * Hold the FIRST reader of the cart's holds until the test releases it.
 *
 * 🔴 The mock wraps the repository function the checkout service imports. The
 * real read still happens — a fabricated return value would let this pass
 * against a service that had stopped reading anything at all.
 */
let gate: { promise: Promise<void>; open: () => void; reached: Promise<void> } | null = null;
vi.mock("../../../src/repositories/cart/reservation.repository.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/repositories/cart/reservation.repository.js")
  >("../../../src/repositories/cart/reservation.repository.js");
  return {
    ...actual,
    listCartHolds: async (cartId: string) => {
      if (gate) {
        const waiting = gate;
        gate = null;
        waiting.open();
        await waiting.promise;
      }
      return actual.listCartHolds(cartId);
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, guestCartWith, makeProduct, ADDRESS } =
  await import("./_fixtures.js");
const { holdCartForCheckout } =
  await import("../../../src/repositories/cart/reservation.repository.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

function makeGate() {
  let open!: () => void;
  let arrived!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  return { promise, reached, open: arrived, release: open };
}

describe("POST /checkout/ — the holds a checkout claims (#1083)", () => {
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
    gate = null;
    shop = await seedShop();
  });

  let addressCounter = 0;
  const anIp = () => `198.51.100.${++addressCounter}`;
  const checkout = (cookie: string, remoteAddress: string) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress,
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        email: "guest@example.com",
        consentAccepted: true,
      },
    });

  const ordersForProduct = (productId: string) =>
    prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } });

  it("a checkout that reaches the claim after the holds have gone is refused", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "claim-nothing");

    // The loser goes first and is stopped in the gap, PAST the availability
    // check — which passes for it, because the piece is still its own cart's.
    const held = makeGate();
    gate = { promise: held.promise, open: held.open, reached: held.reached };
    const loser = checkout(cookie, anIp());
    await held.reached;

    // The winner runs the whole way through: it keeps the same hold (the cart's
    // own), claims it, and commits.
    const winner = await checkout(cookie, anIp());
    expect(winner.statusCode, winner.body.slice(0, 200)).toBe(201);

    // Only now does the loser read the cart's holds — and there are none.
    held.release();
    const lost = await loser;

    expect(lost.statusCode, lost.body.slice(0, 300)).toBe(409);
    expect(await ordersForProduct(productId), "the piece was sold twice").toBe(1);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("🔴 a piece it needs is gone while a hold it does not need remains", async () => {
    // What separates COVERAGE from the two weaker answers, and neither of them
    // is a straw man — both were tried by sabotage and both passed every other
    // scenario in this file.
    //
    //   a COUNT     — "the cart still holds as many as it needs" is satisfied by
    //                 the wrong hold.
    //   EMPTINESS   — "the list is not empty" is satisfied by the wrong hold too.
    //
    // The state is reachable: `removeCartLine` deletes the line and leaves the
    // reservation, so a cart can genuinely hold a piece no line asks for; and a
    // hold can leave ACTIVE on its own — the TTL sweep RELEASES it — between the
    // availability check and the claim.
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "claim-wrong-piece");
    const cart = await prisma.cart.findFirstOrThrow();

    // A hold this cart keeps for a line it no longer has.
    const other = await makeProduct("claim-orphan", 90_000);
    expect(
      await holdCartForCheckout([other.id], cart.id, new Date(Date.now() + 3_600_000), true),
    ).toBeNull();

    const held = makeGate();
    gate = { promise: held.promise, open: held.open, reached: held.reached };
    const attempt = checkout(cookie, anIp());
    await held.reached;

    // …and the piece it actually needs leaves ACTIVE while it waits.
    await prisma.reservation.updateMany({
      where: { cartId: cart.id, productEntryId: productId },
      data: { status: "RELEASED" },
    });

    held.release();
    const answer = await attempt;

    // One required piece, one hold still on the cart — a count and an emptiness
    // test both say yes, and the hold is for the wrong piece.
    expect(await prisma.reservation.count({ where: { cartId: cart.id, status: "ACTIVE" } })).toBe(
      1,
    );
    expect(answer.statusCode, answer.body.slice(0, 300)).toBe(409);
    expect(await ordersForProduct(productId), "an order for a piece it was not holding").toBe(0);
  });

  it("🔴 non-vacuity — with nothing blocked, the same two checkouts give 201 then 201, one live", async () => {
    // Without this, the scenario above passes against a checkout that refuses
    // everything, and against a gate that never let its caller through at all.
    // The second checkout supersedes the first (P0-4): it is cancelled and gives
    // its hold back, and the second claims it, so one order is live for the piece.
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "claim-sequential");

    const first = await checkout(cookie, anIp());
    expect(first.statusCode, first.body.slice(0, 200)).toBe(201);
    const second = await checkout(cookie, anIp());
    expect(second.statusCode, second.body.slice(0, 200)).toBe(201);
    expect(
      await prisma.order.count({
        where: { stateKey: "pending_payment", lines: { some: { productEntryId: productId } } },
      }),
    ).toBe(1);
  });
});
