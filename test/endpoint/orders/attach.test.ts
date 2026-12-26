import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { mayActOnOrder } = await import("../../../src/services/checkout/order-access.js");
const { GUEST_LOOKUP_FAILURES_PER_PHONE } =
  await import("../../../src/services/order/guest-lookup-budget.js");

/** Scenarios: docs/endpoints/scenarios/orders/POST_me_orders_attach.md */
const PHONE = "+15550100001";
let app: FastifyInstance;
let n = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  fakeRedis.store.clear();
});

const placed = (over: Record<string, unknown> = {}) =>
  prisma.order.create({
    data: {
      orderNumber: `T-2026-${String(++n).padStart(6, "0")}`,
      email: null,
      phone: PHONE,
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      ...over,
    } as never,
  });
const buyer = (over: Record<string, unknown> = {}) =>
  asUser(app, { email: null, phone: PHONE, phoneVerifiedAt: new Date(), ...over });
const attach = (cookie: string, orderNumber: string) =>
  app.inject({
    method: "POST",
    url: "/me/orders/attach",
    headers: { cookie },
    remoteAddress: `10.69.${Math.floor(++n / 250)}.${n % 250}`,
    payload: { orderNumber },
  });
const ownerOf = async (id: string) =>
  (await prisma.order.findUniqueOrThrow({ where: { id } })).userId;

describe("POST /me/orders/attach — a guest order placed with the account's phone (#68)", () => {
  it("🔴 S1 200 round-trip — the order becomes the account's; again, the same answer", async () => {
    const order = await placed();
    const me = await buyer();
    for (let i = 0; i < 2; i += 1) {
      const res = await attach(me.cookie, order.orderNumber);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ order: { id: order.id, phone: PHONE } });
    }
    expect(await ownerOf(order.id)).toBe(me.id);
    const mine = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}`,
      headers: { cookie: me.cookie },
    });
    expect(mine.statusCode).toBe(200);
  });

  it("🔒 S2 404 — every way of not matching is one answer, and nothing moves", async () => {
    const owner = await asUser(app);
    const taken = await placed({ userId: owner.id });
    const another = await placed({ phone: "+15550100009" });
    const label = await placed({
      email: "other@example.com",
      phone: null,
      shipTo: { phone: PHONE, address1: "Via 1" },
    });
    const free = await placed();
    const me = await buyer();
    const answers = [];
    for (const number of [
      "T-0000-000000",
      taken.orderNumber,
      another.orderNumber,
      label.orderNumber,
    ]) {
      answers.push(expectError(await attach(me.cookie, number), 404).key);
    }
    const unproved = await buyer({ phone: "+15550100008", phoneVerifiedAt: null });
    answers.push(expectError(await attach(unproved.cookie, free.orderNumber), 404).key);
    expect(new Set(answers)).toEqual(new Set(["order.not_found"]));
    expect(await ownerOf(taken.id)).toBe(owner.id);
    expect(await ownerOf(another.id)).toBeNull();
    expect(await ownerOf(label.id)).toBeNull();
  });

  it("🔒 S3 404 — a phone's failed tries run out, the right number included", async () => {
    const order = await placed();
    const me = await buyer();
    // Spent at the lookup, from ten addresses: one budget for both doors.
    for (let i = 0; i < GUEST_LOOKUP_FAILURES_PER_PHONE; i += 1) {
      const miss = await app.inject({
        method: "POST",
        url: "/orders/lookup/phone",
        remoteAddress: `10.70.0.${i + 1}`,
        payload: { orderNumber: `T-0000-${i}`, phone: PHONE },
      });
      expectError(miss, 404);
    }
    expectError(await attach(me.cookie, order.orderNumber), 404);
    expect(await ownerOf(order.id)).toBeNull();
  });

  it("S4 401 signed out, 400 without a number", async () => {
    expectError(await attach("", "T-1"), 401);
    const me = await buyer();
    const res = await app.inject({
      method: "POST",
      url: "/me/orders/attach",
      headers: { cookie: me.cookie },
      payload: {},
    });
    expectError(res, 400);
  });

  it("🔒 who may pay a guest order: its proved phone, and never two people who both lack an email", async () => {
    const order = await placed({ phone: "+15550100009" });
    const subject = { ...order, guestTokenHash: null };
    const nobody = await asUser(app, { email: null, phone: null, emailVerifiedAt: new Date() });
    const stranger = await buyer();
    const unproved = await asUser(app, {
      email: null,
      phone: "+15550100009",
      phoneVerifiedAt: null,
    });
    for (const person of [nobody, stranger, unproved]) {
      expect(await mayActOnOrder(subject, { requesterUserId: person.id })).toBe(false);
    }
    await prisma.user.update({
      where: { id: unproved.id },
      data: { phoneVerifiedAt: new Date() },
    });
    expect(await mayActOnOrder(subject, { requesterUserId: unproved.id })).toBe(true);
  });
});

describe("POST /orders/lookup/phone — by the phone the order was placed with (#68)", () => {
  it("🔴 finds an order that has no delivery phone, and says nothing of its contact", async () => {
    const order = await placed();
    const res = await app.inject({
      method: "POST",
      url: "/orders/lookup/phone",
      payload: { orderNumber: order.orderNumber, phone: "+1 555 010 0001" },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(PHONE);
  });

  it("a lookup by email of an order that has none is the 404 of any miss", async () => {
    const order = await placed();
    const res = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: order.orderNumber, email: "null@example.com" },
    });
    expectError(res, 404);
  });
});
