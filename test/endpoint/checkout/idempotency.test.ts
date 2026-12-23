import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, FastifyRequest } from "fastify";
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
const { isSecretEnvelope } = await import("../../../src/lib/crypto/secret-box.js");
const { seedShop, setSetting, guestCartWith, makeProduct, ADDRESS } =
  await import("./_fixtures.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * `Idempotency-Key` on `POST /checkout/`: a buyer whose answer was lost, on a
 * bad connection, presses again and gets the order the first press placed.
 *
 * The checkout serves guests, so the record is a guest's when nobody is signed
 * in: named by the SHA-256 of this storefront's cart token, never the token.
 * The answer is an order with an address and a phone, stored secret-boxed.
 *
 * The race is made with a rendezvous, not a delay: a hook holds the first
 * checkout after its order is written and before its answer is kept, and the
 * second is let go only once it has found the first one's record running.
 */
describe("POST /checkout/ — a repeated checkout is answered with the order it placed", () => {
  let app: FastifyInstance;
  let shop: Shop;
  /** While set, the next checkout waits here in `onSend`, after its handler ran. */
  let hold: { reached: () => void; release: Promise<void> } | null = null;

  beforeAll(async () => {
    app = await buildApp();
    // App-wide `onSend` runs before the route's own, so the order is written
    // and the record is still running: the window a lost answer opens.
    app.addHook("onSend", async (request: FastifyRequest, _reply, payload) => {
      if (hold && request.method === "POST" && request.url === "/checkout") {
        const current = hold;
        hold = null;
        current.reached();
        await current.release;
      }
      return payload;
    });
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    hold = null;
  });

  // `/checkout` allows 20 a minute per address, and the limiter is not reset
  // between tests: each request comes from its own.
  let addressCounter = 0;
  const anIp = () => `198.51.100.${++addressCounter}`;
  const KEY = "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";

  const payload = (over: Record<string, unknown> = {}) => ({
    shippingMethodId: shop.homeMethodId,
    address: ADDRESS,
    email: "guest@example.com",
    consentAccepted: true,
    ...over,
  });
  const checkout = (cookie: string, key: string | undefined, body = payload()) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie, ...(key === undefined ? {} : { "idempotency-key": key }) },
      remoteAddress: anIp(),
      payload: body,
    });
  const orderIdOf = (res: { json: () => unknown }) =>
    (res.json() as { order: { id: string } }).order.id;

  it("K1 201 — a guest's repeat is the first answer, replayed, and one order exists", async () => {
    const { cookie, productId } = await guestCartWith(app, "kettle");

    const first = await checkout(cookie, KEY);
    expect(first.statusCode, first.body).toBe(201);
    const again = await checkout(cookie, KEY);
    expect(again.statusCode).toBe(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(orderIdOf(again)).toBe(orderIdOf(first));
    expect(
      await prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } }),
    ).toBe(1);

    // The guest is kept as a hash: the cart token is in no column of the row,
    // and the stored answer (an address, an email) is secret-boxed.
    const token = cookie.split("=")[1]!;
    const [row] = await prisma.idempotencyRecord.findMany();
    expect(row).toMatchObject({ userId: null, clientId: null, sensitive: true });
    expect(row!.guestKeyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(isSecretEnvelope(row!.responseBody!)).toBe(true);
  });

  it("K2 201 — a signed-in buyer's repeat is the same order, kept under the account", async () => {
    const buyer = await asUser(app);
    const product = await makeProduct("lamp", 90_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: buyer.cookie },
      payload: { productId: product.id },
    });

    const first = await checkout(buyer.cookie, KEY, payload({ email: undefined }));
    expect(first.statusCode, first.body).toBe(201);
    const again = await checkout(buyer.cookie, KEY, payload({ email: undefined }));
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(orderIdOf(again)).toBe(orderIdOf(first));
    expect(await prisma.order.count({ where: { userId: buyer.id } })).toBe(1);
    expect(await prisma.idempotencyRecord.findFirstOrThrow()).toMatchObject({
      userId: buyer.id,
      guestKeyHash: null,
    });
  });

  it("K3 422 — the same key with another body is refused, and no second order is placed", async () => {
    const { cookie, productId } = await guestCartWith(app, "vase");
    expect((await checkout(cookie, KEY)).statusCode).toBe(201);

    const changed = await checkout(cookie, KEY, payload({ email: "someone-else@example.com" }));
    expectError(changed, 422, "VALIDATION_FAILED");
    expect((changed.json() as { error: { key: string } }).error.key).toBe("idempotency.key_reused");
    expect(
      await prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } }),
    ).toBe(1);
  });

  it("K4 201 — another guest sending the same key is another attempt, and never sees the first order", async () => {
    const a = await guestCartWith(app, "chair");
    const b = await guestCartWith(app, "table");

    const first = await checkout(a.cookie, KEY);
    const second = await checkout(b.cookie, KEY);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBeUndefined();
    expect(orderIdOf(second)).not.toBe(orderIdOf(first));
    // B's answer holds B's order and nothing of A's.
    expect(second.body).not.toContain(orderIdOf(first));
    expect(await prisma.idempotencyRecord.count()).toBe(2);
  });

  it("K5 201 — a guest with no cart cookie is served without a record", async () => {
    // No cookie: no cart, so the checkout refuses an empty one, and there is
    // nobody to keep a repeat for.
    const res = await checkout("", KEY);
    expect(res.statusCode).toBe(400);
    expect(await prisma.idempotencyRecord.count()).toBe(0);
  });

  it("K6 🔴 two presses at once with one key place one order, and both are answered with it", async () => {
    const { cookie, productId } = await guestCartWith(app, "lantern");
    let reached!: () => void;
    let release!: () => void;
    const atTheHold = new Promise<void>((resolve) => (reached = resolve));
    hold = { reached, release: new Promise<void>((resolve) => (release = resolve)) };

    const first = checkout(cookie, KEY);
    await atTheHold;
    // The first order is written; its record is still running.
    expect(
      await prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } }),
    ).toBe(1);

    const lookups = vi.spyOn(prisma.idempotencyRecord, "findUnique");
    const second = checkout(cookie, KEY);
    // The rendezvous: the second has met the first one's record and is waiting
    // on it, not running the handler.
    await vi.waitFor(() => expect(lookups).toHaveBeenCalled());
    release();

    const [a, b] = await Promise.all([first, second]);
    lookups.mockRestore();
    expect(a.statusCode, a.body).toBe(201);
    expect(b.statusCode, b.body).toBe(201);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(orderIdOf(b)).toBe(orderIdOf(a));
    expect(
      await prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } }),
    ).toBe(1);
  });
});
