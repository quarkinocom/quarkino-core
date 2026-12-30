import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const cartFx = await import("./_fixtures.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/** Waits until `count` sessions of this database wait on a lock: the state, not a time. */
async function untilBlocked(count: number) {
  await vi.waitFor(
    async () => {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect(row!.n).toBeGreaterThanOrEqual(count);
    },
    { timeout: 10_000, interval: 20 },
  );
}

/**
 * A page opens with several requests at once, and each of them may be the
 * person's first. All answer the one cart; none is a 500.
 *
 * The rendezvous is a row lock: the test's own transaction holds the row the
 * requests need until every one of them is waiting for it.
 */
describe("the first requests of a signed-in person, at once", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await cartFx.setFeature("cart", true);
    await cartFx.seedShop();
  });

  const read = (cookie: string) => app.inject({ method: "GET", url: "/cart", headers: { cookie } });

  async function aPerson() {
    const user = await prisma.user.create({ data: { email: "first@example.test" } });
    return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  /** Runs `requests` while another request's cart for the person is written and not yet committed. */
  async function whileAnotherMakesTheCart(userId: string, requests: () => Promise<unknown>[]) {
    let running: Promise<unknown>[] = [];
    const made = await prisma.$transaction(
      async (tx) => {
        const cart = await tx.cart.create({
          data: { userId, organizationId: ROOT_ORGANIZATION_ID },
        });
        running = requests();
        await untilBlocked(running.length);
        return cart;
      },
      { timeout: 20_000 },
    );
    return { made, answers: await Promise.all(running) };
  }

  type Answer = Awaited<ReturnType<typeof read>>;

  it("🔴 200 — a read answers the cart another request made in the meantime", async () => {
    const { cookie, user } = await aPerson();
    const { made, answers } = await whileAnotherMakesTheCart(user.id, () => [read(cookie)]);
    expect((answers as Answer[]).map((res) => res.statusCode)).toEqual([200]);
    expect(await prisma.cart.findMany({ select: { id: true } })).toEqual([{ id: made.id }]);
  });

  it("🔴 200 — signing in with a guest basket merges into the cart made in the meantime", async () => {
    const lamp = await cartFx.makeProduct("lamp", 10_000);
    const guest = await cartFx.openGuestCart(app);
    await cartFx.addLine(app, guest, lamp.id);
    const { cookie, user } = await aPerson();
    const { made, answers } = await whileAnotherMakesTheCart(user.id, () => [
      read(`${cookie}; ${guest}`),
    ]);
    const [res] = answers as Answer[];
    expect(res!.statusCode).toBe(200);
    // The basket came across, so the transaction outlived the conflict.
    expect(res!.json().cart.lines).toMatchObject([{ productId: lamp.id }]);
    expect(await prisma.cart.findMany({ select: { id: true } })).toEqual([{ id: made.id }]);
  });

  it("🔴 200 — two requests carrying the same guest basket merge it once", async () => {
    const lamp = await cartFx.makeProduct("lamp", 10_000);
    const guest = await cartFx.openGuestCart(app);
    await cartFx.addLine(app, guest, lamp.id);
    const { cookie, user } = await aPerson();
    await prisma.cart.create({ data: { userId: user.id, organizationId: ROOT_ORGANIZATION_ID } });

    let running: Promise<Answer>[] = [];
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM carts WHERE token IS NOT NULL FOR UPDATE`;
        running = [read(`${cookie}; ${guest}`), read(`${cookie}; ${guest}`)];
        await untilBlocked(2);
      },
      { timeout: 20_000 },
    );
    const answers = await Promise.all(running);
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200]);
    for (const res of answers) {
      expect(res.json().cart.lines).toMatchObject([{ productId: lamp.id }]);
    }
    expect(await prisma.cartLine.count()).toBe(1);
  });
});
