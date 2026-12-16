import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";
import type { CartBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setCommerceSetting, setFeature, makeProduct, openGuestCart, addLine } =
  await import("./_fixtures.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");

/**
 * The 48-hour hold on a one-of-one piece (M30 T30.12, #581).
 *
 * ## The loser of a race must leave nothing behind
 *
 * This is the endpoint where two customers genuinely collide. Adding to a
 * basket does not reserve, so two baskets may hold the same piece; the first to
 * `POST /cart/reserve` wins it and the second must be refused. The refusal has
 * two halves and only one of them is a status code: the loser gets a 409, AND
 * the loser leaves **no `Reservation` row**. A rolled-back transaction that
 * still wrote a row would show up months later as a piece nobody can buy and
 * nobody is holding.
 *
 * S3 asserts that with **two carts**, not by reserving twice from one. Those
 * are different mechanisms — the same cart keeps its own hold (#1137), which
 * proves nothing about contention — and the bundle's acceptance criterion names
 * the two-cart form for exactly that reason.
 *
 * ## All-or-nothing is the interesting part of a multi-piece basket
 *
 * `reserveManyAtomic` takes the pieces in sorted order inside one transaction
 * and throws on the first unavailable one. S4 puts a free piece and a taken
 * piece in one basket and asserts the free piece is **still on the shelf**
 * afterwards: a partial hold would leave a customer holding half an order they
 * cannot complete, and the other half withdrawn from everyone else.
 *
 * ## What a hold actually moves
 *
 * A hold is not just a row. It flips `product_units.availability` to `reserved`
 * under a guarded conditional update — the guard is what makes two concurrent
 * reserves impossible — and projects that onto the entry's `data.availability`
 * so the storefront card agrees. S2 asserts all three, because a row without
 * the transition is a hold nothing enforces.
 */
describe("POST /cart/reserve — hold the basket", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  const body = (res: { json: () => unknown }) => res.json() as CartBody;
  const reserve = (cookie: string) =>
    app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } });

  /** A guest basket holding `n` fresh pieces. */
  async function basket(prefix: string, prices: number[]) {
    const cookie = await openGuestCart(app);
    const ids: string[] = [];
    for (const [i, price] of prices.entries()) {
      const product = await makeProduct(`${prefix}-${i}`, price);
      await addLine(app, cookie, product.id);
      ids.push(product.id);
    }
    return { cookie, ids };
  }

  /**
   * Every read this request makes, counted (#1145).
   *
   * Not a duration: a reserve that resolves the basket twice is a reserve that
   * costs the cart read twice, and a number says that where a millisecond
   * cannot. Every delegate the cart path touches is spied at once, so a second
   * pass cannot hide in a repository nobody thought to name.
   */
  async function countReads(run: () => Promise<unknown>): Promise<number> {
    const models = ["entry", "cart", "cartLine", "reservation", "productUnit", "setting", "coupon"];
    const methods = ["findMany", "findFirst", "findUnique", "count", "findUniqueOrThrow"];
    const client = prisma as unknown as Record<string, Record<string, () => unknown>>;
    const spies: { calls: () => number; restore: () => void }[] = [];
    for (const model of models) {
      for (const method of methods) {
        if (typeof client[model]?.[method] !== "function") continue;
        const spy = vi.spyOn(client[model]!, method);
        spies.push({ calls: () => spy.mock.calls.length, restore: () => spy.mockRestore() });
      }
    }
    try {
      await run();
      return spies.reduce((n, spy) => n + spy.calls(), 0);
    } finally {
      for (const spy of spies) spy.restore();
    }
  }

  it("🔴 S14 — a reserve resolves the basket ONCE: it costs the cart read, not twice it (#1145)", async () => {
    const { cookie } = await basket("counted", [100_000, 120_000, 140_000]);
    await reserve(cookie); // the first reserve takes the holds; measure a repeat
    const read = () => app.inject({ method: "GET", url: "/cart/", headers: { cookie } });

    const reads = await countReads(read);
    const reserves = await countReads(() => reserve(cookie));

    // A repeat reserve is the cart read plus the reservation's own work: the
    // config, the holds this cart already has, and nothing else. It used to be
    // the whole read again — 32 queries against 15 on the perf cart.
    expect(reads).toBeGreaterThan(0);
    expect(
      reserves,
      `a reserve made ${reserves} reads against the cart read's ${reads}: the basket is being resolved twice`,
    ).toBeLessThanOrEqual(reads + 4);
  });

  it("S1 — a basket of one is held, and the response still reads as a cart", async () => {
    const { cookie, ids } = await basket("solo", [100_000]);
    const res = await reserve(cookie);

    expect(res.statusCode).toBe(200);
    expect(body(res).cart.lines).toHaveLength(1);
    await expectPersisted("reservation", { productEntryId: ids[0] }, { status: "ACTIVE" });
  });

  it("🔴 S2 — the hold moves the unit AND the storefront's copy of it", async () => {
    const { cookie, ids } = await basket("moved", [100_000]);
    await reserve(cookie);

    const row = await expectPersisted<{ productUnitId: string; cartId: string | null }>(
      "reservation",
      { productEntryId: ids[0] },
      { status: "ACTIVE", exclusive: true, quantity: 1 },
    );
    // The authoritative column.
    const unit = await prisma.productUnit.findUnique({ where: { id: row.productUnitId } });
    expect(unit?.availability, "the hold did not take the unit off the shelf").toBe("reserved");
    // The projection the storefront actually renders.
    const entry = await prisma.entry.findUnique({ where: { id: ids[0] } });
    expect((entry?.data as { availability?: string } | null)?.availability).toBe("reserved");
    // The hold belongs to the basket that took it.
    const cart = await prisma.cart.findFirst({
      where: { lines: { some: { productEntryId: ids[0] } } },
    });
    expect(row.cartId).toBe(cart?.id);
  });

  it("🔴 S3 — two baskets, one piece: the loser is refused and leaves NO row", async () => {
    const contested = await makeProduct("contested", 250_000);
    const first = await openGuestCart(app);
    const second = await openGuestCart(app);
    // Both may hold it — adding does not reserve.
    await addLine(app, first, contested.id);
    await addLine(app, second, contested.id);

    const winner = await reserve(first);
    expect(winner.statusCode).toBe(200);

    const loser = await reserve(second);
    const envelope = expectError(loser, 409);
    // 🔴 The REASON matters, not just the code. An empty basket is also a 409,
    // so asserting the status alone would pass even if the contested piece had
    // been quietly pruned from the loser's basket before the reserve ran.
    expect(envelope.message).toBe("One or more pieces are no longer available to reserve.");

    // 🔴 One hold exists, and it is the winner's. A loser that left a row
    // behind would take the piece off the shelf for nobody.
    const holds = await prisma.reservation.findMany({ where: { productEntryId: contested.id } });
    expect(holds, "the losing reserve left a Reservation row behind").toHaveLength(1);
    const winnerCart = await prisma.cart.findFirst({
      where: { token: first.replace("cart_token=", "") },
    });
    expect(holds[0]?.cartId).toBe(winnerCart?.id);
    expect(holds[0]?.status).toBe("ACTIVE");
  });

  it("🔴 S4 — all-or-nothing: one taken piece leaves the free one on the shelf", async () => {
    const free = await makeProduct("free", 100_000);
    const taken = await makeProduct("taken", 200_000);

    // Both baskets are filled FIRST. Adding a piece that is already reserved is
    // itself a 409, so a basket assembled after the rival's hold could never
    // reach the all-or-nothing path this scenario is about.
    const mine = await openGuestCart(app);
    await addLine(app, mine, free.id);
    await addLine(app, mine, taken.id);

    const rival = await openGuestCart(app);
    await addLine(app, rival, taken.id);
    expect((await reserve(rival)).statusCode).toBe(200);

    const refused = await reserve(mine);
    const envelope = expectError(refused, 409);
    expect(envelope.message).toBe("One or more pieces are no longer available to reserve.");

    // 🔴 The rollback reached the piece that WAS available. A partial hold
    // would withdraw it from everyone while holding nothing worth having.
    expect(
      await prisma.reservation.count({ where: { productEntryId: free.id } }),
      "the free piece was held despite the whole reserve failing",
    ).toBe(0);
    const entry = await prisma.entry.findUnique({ where: { id: free.id } });
    expect((entry?.data as { availability?: string } | null)?.availability).toBe("in_stock");
  });

  it("S5 — a second, different input: two free pieces are held together", async () => {
    const { cookie, ids } = await basket("pair", [100_000, 200_000]);
    const res = await reserve(cookie);

    expect(res.statusCode).toBe(200);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(2);
    for (const id of ids) {
      await expectPersisted("reservation", { productEntryId: id }, { status: "ACTIVE" });
    }
  });

  it("S6 — reserving an empty basket is a 409, not an empty success", async () => {
    const cookie = await openGuestCart(app);
    expectError(await reserve(cookie), 409);
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("🔴 S7 — reserving the same basket twice keeps the hold, and moves nothing (#1137)", async () => {
    const { cookie, ids } = await basket("twice", [100_000]);
    expect((await reserve(cookie)).statusCode).toBe(200);
    const first = await expectPersisted<{ id: string; expiresAt: Date }>("reservation", {
      productEntryId: ids[0],
    });

    // It used to be a 409 telling the buyer their own piece was "no longer
    // available to reserve": the unit was `reserved`, so the move from
    // `in_stock` failed. A double click, a retry, a return to the basket.
    const again = await reserve(cookie);
    expect(again.statusCode).toBe(200);
    const rows = await prisma.reservation.findMany({ where: { productEntryId: ids[0] } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.id, status: "ACTIVE" });
    // Kept, not extended: extending is the operator's action, and a button
    // pressed every two days would otherwise hold a one-of-one piece for ever.
    expect(rows[0]!.expiresAt.getTime()).toBe(first.expiresAt.getTime());
  });

  it("🔴 S8 — with reservations switched off the answer is 403, and nothing is held", async () => {
    const { cookie } = await basket("disabled", [100_000]);
    await setCommerceSetting("reserve_enabled", "BOOLEAN", false);

    // 403 rather than 404: the endpoint exists, the shop has turned the
    // behaviour off. That is a different thing from a feature that is not
    // installed, which is S10.
    expectError(await reserve(cookie), 403);
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("S9 — the hold expires on the shop's configured TTL, not on a constant", async () => {
    await setCommerceSetting("reserve_ttl_hours", "NUMBER", 2);
    const before = Date.now();
    const { cookie, ids } = await basket("ttl", [100_000]);
    expect((await reserve(cookie)).statusCode).toBe(200);

    const hold = await expectPersisted<{ expiresAt: Date }>("reservation", {
      productEntryId: ids[0],
    });
    const hours = (hold.expiresAt.getTime() - before) / 3_600_000;
    // Two hours, not the 48-hour default — the number came from configuration.
    expect(hours).toBeGreaterThan(1.9);
    expect(hours).toBeLessThan(2.6);
  });

  it("🔴 S11 — a held piece and a new one: the held one is kept, the new one is held (#1137)", async () => {
    const { cookie, ids } = await basket("grown", [100_000]);
    expect((await reserve(cookie)).statusCode).toBe(200);
    const held = await expectPersisted<{ id: string; expiresAt: Date }>("reservation", {
      productEntryId: ids[0],
    });
    const added = await makeProduct("grown-late", 120_000);
    await addLine(app, cookie, added.id);

    expect((await reserve(cookie)).statusCode).toBe(200);
    const kept = await prisma.reservation.findMany({ where: { productEntryId: ids[0] } });
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ id: held.id });
    expect(kept[0]!.expiresAt.getTime()).toBe(held.expiresAt.getTime());
    await expectPersisted("reservation", { productEntryId: added.id }, { status: "ACTIVE" });
  });

  it("🔴 S12 — two reserves from one basket at once both succeed, one hold per piece (#1137)", async () => {
    const { cookie, ids } = await basket("double-click", [100_000, 110_000]);
    const [a, b] = await Promise.all([reserve(cookie), reserve(cookie)]);

    // The one that loses the conditional move sees the winner's committed hold
    // on a fresh read and keeps it; before #1137 it answered 409.
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    for (const id of ids) {
      expect(
        await prisma.reservation.count({ where: { productEntryId: id, status: "ACTIVE" } }),
      ).toBe(1);
    }
  });

  /**
   * Resolves once some session in THIS worker's database is waiting on a lock.
   * A server-side fact, polled, is what orders the race below; a delay would
   * pass on an idle machine and prove nothing on a loaded one.
   */
  async function waitForABlockedSession(): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("no session ever blocked — the barrier did not order anything");
  }

  it("🔴 S13 — the loser of the same basket's race keeps the winner's hold, the race forced (#1137)", async () => {
    // S12 does not reach the re-check: two injected requests mostly run one
    // after the other, and the second's first read already sees the hold.
    // Removing the re-check left S12 green three runs out of three. So the
    // interleaving is built here: the "winner" moves the unit and writes this
    // basket's hold in a transaction it does not commit, the reserve reads
    // before that commit, and its conditional move waits on the row lock.
    const { cookie, ids } = await basket("forced", [100_000]);
    const piece = ids[0]!;
    const cart = await prisma.cart.findUniqueOrThrow({
      where: { token: cookie.replace(/^cart_token=/, "") },
    });
    const unit = await ensureImplicitUnit(piece);

    let commit!: () => void;
    const gate = new Promise<void>((resolve) => (commit = resolve));
    const winner = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          UPDATE "product_units" SET "availability" = 'reserved' WHERE "id" = ${unit.id}`;
        await tx.reservation.create({
          data: {
            productEntryId: piece,
            productUnitId: unit.id,
            exclusive: true,
            cartId: cart.id,
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        });
        await gate;
      },
      { timeout: 20_000 },
    );

    const loser = reserve(cookie);
    await waitForABlockedSession();
    commit();
    await winner;

    const res = await loser;
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(
      await prisma.reservation.count({ where: { productEntryId: piece, status: "ACTIVE" } }),
    ).toBe(1);
  });

  it("🔴 S10 — with the cart feature off, reserving denies the endpoint exists", async () => {
    const { cookie } = await basket("gated", [100_000]);
    await setFeature("cart", false);
    expectError(await reserve(cookie), 404);
    expect(await prisma.reservation.count()).toBe(0);
  });
});
