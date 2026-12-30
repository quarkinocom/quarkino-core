import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /orders/lookup  (tier 2, public).
 * Scenarios: docs/endpoints/scenarios/orders/POST_orders_lookup.md
 * Depends on: POST /checkout (the order the guest is looking up).
 *
 * 🔴 THE TWO REFUSALS ARE COMPARED TO EACH OTHER.
 *
 * The bundle's AC 3 asks that a mismatched email not confirm whether an order
 * exists. Two separate `toBe(404)` assertions pass against a system that says
 * "no such order" to one and "that email does not match" to the other — which
 * is precisely the oracle. So the two responses are compared byte for byte, the
 * shape T30.22 AC 5 uses for the notification receipt.
 *
 * 🔴 AND THE PAIR IT AUTHENTICATES ON IS MEASURED, NOT ASSUMED.
 *
 * The design is tokenless by decision (M6 T6.7) and rate-limited "to blunt
 * enumeration" (the route's own comment). It used to authenticate on an address
 * that is not secret plus an INDEX that is not secret — `nextOrderNumber` was a
 * running count, so anybody holding one number held the whole range, and a
 * successful guess returns the full delivery address of a named buyer (#875).
 *
 * The number is eight random digits (#364), or, where the shop asks for a running
 * count, carries five random characters after it. S9 drives the property for
 * both: what a neighbour's number gives does NOT open the door.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");
const { makeCustomer, makeOrder, nextIp } = await import("./_fixtures.js");
const { AUTH_DEFAULT_CALLING_CODE_KEY, AUTH_SETTINGS_GROUP } =
  await import("../../../src/services/settings/auth-settings.js");

const { Redis } = await import("ioredis");
const { resetDegradableCountersForTests } =
  await import("../../../src/services/security/degradable-counter.js");
const {
  GUEST_LOOKUP_BUDGET_PREFIX,
  GUEST_LOOKUP_FAILURES_PER_PHONE,
  GUEST_LOOKUP_FAILURES_PER_EMAIL,
} = await import("../../../src/services/order/guest-lookup-budget.js");

let app: FastifyInstance;
// The proof budgets live in Redis for an hour, so a rerun would inherit the
// last run's misses on the same phone; each test starts from none. The real
// store the counter uses, not a double.
const redis = new Redis(process.env.REDIS_URL!);

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await redis.quit();
});
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  const budgets = await redis.keys(`${GUEST_LOOKUP_BUDGET_PREFIX}*`);
  if (budgets.length > 0) await redis.del(...budgets);
  resetDegradableCountersForTests();
  vi.clearAllMocks();
});

/**
 * A lookup through the door its proof names: a body with a `phone` and no
 * `email` goes to `POST /orders/lookup/phone`, anything else to the email
 * door. `lookupAt` names the door outright, for the scenarios about which
 * door accepts which body.
 */
const lookupAt = (url: string, payload: Record<string, unknown>, ip = nextIp()) =>
  app.inject({ method: "POST", url, payload, remoteAddress: ip });
const lookup = (payload: Record<string, unknown>, ip = nextIp()) =>
  lookupAt(
    "phone" in payload && !("email" in payload) ? "/orders/lookup/phone" : "/orders/lookup",
    payload,
    ip,
  );

describe("POST /orders/lookup — a guest finds their order by number and email", () => {
  it("S1 200 — the matching pair returns the order and its tracker", async () => {
    const order = await makeOrder({ email: "guest-s1@example.test" });

    const res = await lookup({ orderNumber: order.orderNumber, email: "guest-s1@example.test" });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.orderNumber).toBe(order.orderNumber);
    // The tracker travels WITH the lookup and is not optional (D50.21): a guest
    // has no session to hang a second request on, so removing `events` without
    // this would have left them with less than they had.
    expect(Array.isArray(res.json().tracker.entries)).toBe(true);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("S2 200 — a SIGNED-IN customer's order answers through the same public door", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    // No cookie. The endpoint does not distinguish a guest order from a
    // registered customer's, so the pair is the whole authorisation for both.
    const res = await lookup({ orderNumber: order.orderNumber, email: customer.email });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.shipTo).toMatchObject({ city: "Turin" });
  });

  it("S3 404 — 🔴 a wrong email and an unknown number are byte-identical (bundle AC 3)", async () => {
    const order = await makeOrder({ email: "guest-s3@example.test" });

    const wrongEmail = await lookup({
      orderNumber: order.orderNumber,
      email: "somebody-else@example.test",
    });
    const unknownNumber = await lookup({
      orderNumber: "ORD-2999-999999",
      email: "guest-s3@example.test",
    });

    expectError(wrongEmail, 404, "NOT_FOUND");
    expect(wrongEmail.statusCode).toBe(unknownNumber.statusCode);
    expect(wrongEmail.body).toBe(unknownNumber.body);
    // Headers too: a differing `content-length` or a reason header would be the
    // same oracle wearing different clothes.
    expect(wrongEmail.headers["content-length"]).toBe(unknownNumber.headers["content-length"]);
  });

  it("S4 200 — the email matches case-insensitively and the number is trimmed", async () => {
    const order = await makeOrder({ email: "Mixed.Case@Example.Test" });

    const res = await lookup({
      orderNumber: `  ${order.orderNumber}  `,
      email: "mixed.case@example.test",
    });
    // A customer retyping their own address from an email client must not be
    // refused over capitalisation — the alternative is a support ticket that
    // looks exactly like a lost order.
    expect(res.statusCode).toBe(200);
  });

  it("S5 400 — each missing or malformed field is named", async () => {
    const order = await makeOrder({ email: "guest-s5@example.test" });
    expectValidationError(await lookup({ email: "guest-s5@example.test" }), "orderNumber");
    expectValidationError(await lookup({ orderNumber: order.orderNumber }), "email");
    expectValidationError(
      await lookup({ orderNumber: order.orderNumber, email: "not-an-email" }),
      "email",
    );
    expectValidationError(
      await lookup({ orderNumber: "", email: "guest-s5@example.test" }),
      "orderNumber",
    );
  });

  it("S6 400 — an undeclared field is refused rather than ignored", async () => {
    const order = await makeOrder({ email: "guest-s6@example.test" });
    expectValidationError(
      await lookup({
        orderNumber: order.orderNumber,
        email: "guest-s6@example.test",
        userId: "somebody",
      }),
      "userId",
    );
  });

  it("S7 429 — 🔴 the eleventh attempt from one address is refused (bundle AC 3)", async () => {
    const order = await makeOrder({ email: "guest-s7@example.test" });
    const address = nextIp();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const res = await lookup(
        { orderNumber: order.orderNumber, email: "guest-s7@example.test" },
        address,
      );
      statuses.push(res.statusCode);
    }
    // Ten through, the eleventh refused: the route's own bespoke ceiling, not
    // the deployment default the suite raises.
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses[10]).toBe(429);

    // And the budget is per ADDRESS: a second guest is not locked out by the
    // first. A limiter keyed by the order number would be a denial-of-service
    // against whoever is looking up that order.
    const elsewhere = await lookup(
      { orderNumber: order.orderNumber, email: "guest-s7@example.test" },
      nextIp(),
    );
    expect(elsewhere.statusCode).toBe(200);
  });

  it("S8 404 — a DRAFT an operator is building is not reachable by lookup", async () => {
    const draft = await makeOrder({ email: "guest-s8@example.test", stateKey: "draft" });
    expectError(
      await lookup({ orderNumber: draft.orderNumber, email: "guest-s8@example.test" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S9 — 🔴 a neighbour's eight digits open nothing, and the number itself does (#364)", async () => {
    const first = await makeOrder({ email: "guest-a@example.test" });
    const second = await makeOrder({ email: "guest-b@example.test" });
    expect(second.orderNumber).toMatch(/^[1-9]\d{7}$/);
    for (const step of [1, -1]) {
      const guessed = String(Number(first.orderNumber) + step);
      expect(guessed).not.toBe(second.orderNumber);
      expectError(await lookup({ orderNumber: guessed, email: "guest-b@example.test" }), 404);
    }
    expect(
      (await lookup({ orderNumber: second.orderNumber, email: "guest-b@example.test" })).statusCode,
    ).toBe(200);
  });

  it("S9b 200 — 🔴 the number typed on a Persian or an Arabic keyboard, with spaces around it", async () => {
    const email = "guest-s9b@example.test";
    const order = await makeOrder({ email, phone: "+12025550188" });
    const typedIn = (zero: number) =>
      order.orderNumber.replace(/\d/g, (d) => String.fromCharCode(zero + Number(d)));
    for (const typed of [typedIn(0x06f0), typedIn(0x0660)]) {
      expect(typed).not.toBe(order.orderNumber);
      for (const proof of [{ email }, { phone: "+12025550188" }]) {
        const res = await lookup({ orderNumber: `  ${typed} `, ...proof });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json().order.orderNumber).toBe(order.orderNumber);
      }
    }
    // A number an import brought in such digits is found as it was written.
    await prisma.order.update({ where: { id: order.id }, data: { orderNumber: "۴۲" } });
    expect((await lookup({ orderNumber: "۴۲", email })).statusCode).toBe(200);
  });

  it("S9c — in the `sequence` format the ordinal is consecutive, and the number is not derivable from it (#875)", async () => {
    await prisma.setting.create({
      data: {
        ...{ key: "order_number_format", value: "sequence", group: "commerce" },
        ...{ label: "Format", type: "SELECT" },
      },
    });
    // REVISITED (#875 AC 4). It used to assert that order numbers are
    // consecutive and say that the second factor was therefore the email alone:
    // anybody holding one number held the whole range, and a successful guess
    // returns the full delivery address of a named buyer.
    //
    // `nextOrderNumber` appends five random characters. The ordinal stays,
    // because operators read these as a sequence, so both halves are asserted:
    // the part that is meant to be predictable, and the part that must not be.
    const first = await makeOrder({ email: "guest-a@example.test" });
    const second = await makeOrder({ email: "guest-b@example.test" });

    // `ORD-2026-000002-K4QF2` → ["ORD", "2026", "000002", "K4QF2"].
    const parts = (n: string) => n.split("-");
    const ordinal = (n: string) => Number(parts(n).at(-2));
    const suffix = (n: string) => parts(n).at(-1) ?? "";

    // 🔴 `ordinal` reads the SECOND-TO-LAST segment. The previous version took
    // the last one, which the new format makes the random suffix —
    // `Number("K4QF2")` is NaN, and `expect(NaN).toBe(NaN + 1)` PASSES, because
    // `Object.is(NaN, NaN)` is true. The assertion survived the change it was
    // written to detect and went on reporting green.
    expect(ordinal(second.orderNumber)).toBe(ordinal(first.orderNumber) + 1);
    expect(suffix(second.orderNumber)).toHaveLength(5);
    expect(suffix(second.orderNumber)).not.toBe(suffix(first.orderNumber));
    // Nothing a person can misread back to the wrong order.
    expect(suffix(second.orderNumber)).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);

    // The property, driven rather than argued: hold ONE order number, walk the
    // ordinal to a neighbour, and the door does not open — even with that
    // neighbour's own address, which is the strongest form of the guess.
    const guessed = first.orderNumber.replace(
      `-${parts(first.orderNumber).at(-2)}-`,
      `-${parts(second.orderNumber).at(-2)}-`,
    );
    expect(guessed).not.toBe(second.orderNumber);
    expectError(await lookup({ orderNumber: guessed, email: "guest-b@example.test" }), 404);

    // And the real number still works, so the refusal above is about the guess.
    expect(
      (await lookup({ orderNumber: second.orderNumber, email: "guest-b@example.test" })).statusCode,
    ).toBe(200);
  });

  it("S10 200 — no payment secret, no credential material, and no operator's words", async () => {
    const order = await makeOrder({ email: "guest-s10@example.test" });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: `pi_secret_${order.id}` },
    });
    await prisma.orderEvent.create({
      data: {
        orderId: order.id,
        type: "delivered",
        message: "Left with the neighbour, customer was rude about it.",
      },
    });

    const res = await lookup({ orderNumber: order.orderNumber, email: "guest-s10@example.test" });
    expectNoPii(res.json());
    expect(res.body).not.toContain("pi_secret_");
    // The tracker renders its labels from the message catalogue, so an
    // operator's note cannot ride out on a public endpoint.
    expect(res.body).not.toContain("rude about it");
    expect(res.json().order).not.toHaveProperty("events");
  });

  it("S10b 200 🔒 — no operator's id and no operator's written reason (F-065)", async () => {
    const order = await makeOrder({ email: "guest-s10b@example.test" });
    const operator = await prisma.user.create({
      data: { email: `op-${order.id}@example.test`, role: "ADMIN" },
    });
    await prisma.order.update({
      where: { id: order.id },
      data: {
        closedByAdminId: operator.id,
        createdByAdminId: operator.id,
        priceLockedBy: operator.id,
        referrerUserId: operator.id,
        manualDiscountReason: "OPERATOR-DISCOUNT-NOTE",
        suppressionReason: "OPERATOR-SILENCE-NOTE",
      },
    });
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { reason: "OPERATOR-LINE-NOTE", overrideReason: "OPERATOR-PRICE-NOTE" },
    });

    const res = await lookup({ orderNumber: order.orderNumber, email: "guest-s10b@example.test" });
    expect(res.statusCode).toBe(200);
    const body = res.json().order;
    for (const key of [
      "closedByAdminId",
      "createdByAdminId",
      "priceLockedBy",
      "referrerUserId",
      "manualDiscountReason",
      "suppressionReason",
    ]) {
      expect(body, key).not.toHaveProperty(key);
    }
    for (const line of body.lines) {
      expect(line).not.toHaveProperty("reason");
      expect(line).not.toHaveProperty("overrideReason");
    }
    expect(res.body, "no operator's id").not.toContain(operator.id);
    expect(res.body, "and none of their words").not.toMatch(/OPERATOR-/);
    expect(body.lines.length, "the lines are still there").toBeGreaterThan(0);
  });

  it("S11 404 — a failed lookup writes nothing at all", async () => {
    const order = await makeOrder({ email: "guest-s11@example.test" });
    const before = await prisma.orderEvent.count({ where: { orderId: order.id } });

    await lookup({ orderNumber: order.orderNumber, email: "wrong@example.test" });
    await lookup({ orderNumber: "ORD-2999-000001", email: "guest-s11@example.test" });

    // A read endpoint, and it stays one: no event, no claim, no audit row
    // hanging off a refusal that a later feature might start counting.
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(before);
    await expectRowCount("claim", { orderId: order.id }, 0);
  });

  it("S12 200 — a successful lookup writes nothing either", async () => {
    const order = await makeOrder({ email: "guest-s12@example.test" });
    const before = await prisma.orderEvent.count({ where: { orderId: order.id } });
    expect(
      (await lookup({ orderNumber: order.orderNumber, email: "guest-s12@example.test" }))
        .statusCode,
    ).toBe(200);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(before);
  });

  it("S13 200 — 🔴 `shipTo` answers with the snapshot's keys, and nothing stored beside them (#1096)", async () => {
    // A key no writer accepts, put where a future writer — an import, a
    // migration, a mapper that spreads a saved address row — could put one.
    // While `shipTo` was an open object this tokenless read published whatever
    // the column held; the schema now names the eleven `AddressSnapshot` keys.
    const order = await makeOrder({ email: "guest-s13@example.test" });
    await prisma.order.update({
      where: { id: order.id },
      data: {
        shipTo: {
          firstName: "Ada",
          address1: "1 Analytical Way",
          city: "Turin",
          zip: "10121",
          countryCode: "IT",
          savedAddressUserId: "usr_leaked",
          deliveryNote: "key under the mat",
        },
      },
    });

    const res = await lookup({ orderNumber: order.orderNumber, email: "guest-s13@example.test" });

    expect(res.statusCode).toBe(200);
    expect(res.json().order.shipTo).toEqual({
      firstName: "Ada",
      address1: "1 Analytical Way",
      city: "Turin",
      zip: "10121",
      countryCode: "IT",
      // Said of every address an answer carries; this one names no place.
      cityName: null,
      provinceName: null,
    });
    expect(res.body).not.toContain("usr_leaked");
    expect(res.body).not.toContain("under the mat");
  });
});

/**
 * 🔴 BY NUMBER AND PHONE: THE REFUSALS ARE COMPARED TO EACH OTHER, AND TO A
 * PHONE THAT HAS NO ORDERS AT ALL.
 *
 * A storefront where people sign in by phone has buyers who never gave an
 * address they read. The phone is the second factor beside the order number,
 * exactly where the email was: the number alone opens nothing, and nothing in
 * an answer may tell a phone that has orders from one that has none.
 */
describe("POST /orders/lookup/phone — a guest finds their order by number and phone", () => {
  const PHONE = "+393331234567";

  /** Every part of an answer a caller can read, so two of them compare whole. */
  const seen = (res: Awaited<ReturnType<typeof lookup>>) => ({
    status: res.statusCode,
    body: res.body,
    length: res.headers["content-length"],
    cache: res.headers["cache-control"],
  });

  it("P1 404 — 🔴 a wrong phone, an unknown number, and a phone with no orders answer the same", async () => {
    const order = await makeOrder({ email: "guest-p1@example.test", phone: PHONE });

    const wrongPhone = await lookup({ orderNumber: order.orderNumber, phone: "+393339999999" });
    const unknownNumber = await lookup({ orderNumber: "ORD-2999-999999", phone: PHONE });
    const noOrders = await lookup({ orderNumber: "ORD-2999-999999", phone: "+12025550147" });

    expectError(wrongPhone, 404, "NOT_FOUND");
    expect(seen(unknownNumber)).toEqual(seen(wrongPhone));
    expect(seen(noOrders)).toEqual(seen(wrongPhone));
    // And the same as the email door's refusal: which door was used tells nothing either.
    const wrongEmail = await lookup({ orderNumber: order.orderNumber, email: "x@example.test" });
    expect(seen(wrongEmail)).toEqual(seen(wrongPhone));

    // The right pair opens it, so the refusals above are not a door that never opens.
    const right = await lookup({ orderNumber: order.orderNumber, phone: PHONE });
    expect(right.statusCode).toBe(200);
    expect(right.json().order.orderNumber).toBe(order.orderNumber);
    expect(right.headers["cache-control"]).toBe("private, no-store");
  });

  it("P2 200 — the phone matches however it is written: spaces, `00`, Persian digits, a national form", async () => {
    await prisma.setting.upsert({
      where: { key: AUTH_DEFAULT_CALLING_CODE_KEY },
      update: { value: "39" },
      create: {
        key: AUTH_DEFAULT_CALLING_CODE_KEY,
        value: "39",
        group: AUTH_SETTINGS_GROUP,
        type: "TEXT",
        label: AUTH_DEFAULT_CALLING_CODE_KEY,
      },
    });
    const order = await makeOrder({ email: "guest-p2@example.test", phone: "0333 123 4567" });
    for (const typed of ["+39 333 123 4567", "00393331234567", "۰۳۳۳۱۲۳۴۵۶۷", "0333-1234567"]) {
      const res = await lookup({ orderNumber: order.orderNumber, phone: typed });
      expect(res.statusCode, typed).toBe(200);
    }
  });

  it("P3 404 — an order with no delivery address has no phone to prove, and a draft is never reachable", async () => {
    const pickup = await makeOrder({ email: "guest-p3@example.test", noShipTo: true });
    const draft = await makeOrder({ phone: PHONE, stateKey: "draft" });
    const unknown = await lookup({ orderNumber: "ORD-2999-999999", phone: PHONE });
    expect(seen(await lookup({ orderNumber: pickup.orderNumber, phone: PHONE }))).toEqual(
      seen(unknown),
    );
    expect(seen(await lookup({ orderNumber: draft.orderNumber, phone: PHONE }))).toEqual(
      seen(unknown),
    );
  });

  it("P4 400 — each door takes its own proof and nothing else; a phone too long", async () => {
    const order = await makeOrder({ phone: PHONE });
    const { orderNumber } = order;
    // The email door is main's contract exactly: an email, required, and no phone.
    expect((await lookupAt("/orders/lookup", { orderNumber, phone: PHONE })).statusCode).toBe(400);
    expect(
      (await lookupAt("/orders/lookup", { orderNumber, phone: PHONE, email: order.email }))
        .statusCode,
    ).toBe(400);
    expect((await lookupAt("/orders/lookup", { orderNumber })).statusCode).toBe(400);
    // The phone door: a phone, required, and no email.
    expect(
      (await lookupAt("/orders/lookup/phone", { orderNumber, phone: PHONE, email: order.email }))
        .statusCode,
    ).toBe(400);
    expectValidationError(await lookupAt("/orders/lookup/phone", { orderNumber }), "phone");
    expectValidationError(await lookup({ orderNumber, phone: "1".repeat(33) }), "phone");
    // Not a phone at all is a refusal like any other, not a hint about the order.
    expect(seen(await lookup({ orderNumber: order.orderNumber, phone: "nope" }))).toEqual(
      seen(await lookup({ orderNumber: "ORD-2999-999999", phone: PHONE })),
    );
  });

  it("P5 429 — 🔴 the two routes share one address's budget: five by email, five by phone, the eleventh refused", async () => {
    const order = await makeOrder({ email: "guest-p5@example.test", phone: PHONE });
    const address = nextIp();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      statuses.push(
        (await lookup({ orderNumber: order.orderNumber, email: "guest-p5@example.test" }, address))
          .statusCode,
      );
    }
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push(
        (await lookup({ orderNumber: order.orderNumber, phone: "+393330000000" }, address))
          .statusCode,
      );
    }
    expect(statuses.slice(0, 5)).toEqual(Array(5).fill(200));
    expect(statuses.slice(5, 10)).toEqual(Array(5).fill(404));
    expect(statuses[10]).toBe(429);
  });

  it("P7 404 — 🔴 a stored phone that is not a number matches nothing, not even other junk", async () => {
    const order = await makeOrder({ email: "guest-p7@example.test", phone: "n/a" });
    const unknown = await lookup({ orderNumber: "ORD-2999-999999", phone: PHONE });
    for (const typed of ["n/a", "nope", "-", "12"]) {
      expect(seen(await lookup({ orderNumber: order.orderNumber, phone: typed })), typed).toEqual(
        seen(unknown),
      );
    }
  });

  it("P8 200 — 🔴 a phone proof answers the smaller order: exactly its keys, deep, and no address, email or money", async () => {
    const order = await makeOrder({ email: "guest-p8@example.test", phone: PHONE });
    // Cancelled, so `cancellation` is an object whose keys the test can pin.
    await prisma.order.update({ where: { id: order.id }, data: { cancelledAt: new Date() } });
    const res = await lookup({ orderNumber: order.orderNumber, phone: PHONE });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      order: Record<string, unknown> & { lines: Record<string, unknown>[] };
      tracker: { orderNumber: string };
    };
    expect(Object.keys(body.order).sort()).toEqual(
      [
        "orderNumber",
        "status",
        "statusCategory",
        "statusLabel",
        "paymentStatus",
        "createdAt",
        "paidAt",
        "cancelledAt",
        "cancellation",
        "closedAt",
        "handedOverAt",
        "deliveryType",
        "shippingMethodTitle",
        "shippingCourier",
        "trackingCode",
        "estimatedDeliveryAt",
        "deliverySlot",
        "lines",
      ].sort(),
    );
    expect(body.order.lines.length).toBeGreaterThan(0);
    for (const line of body.order.lines) {
      expect(Object.keys(line).sort()).toEqual(["image", "quantity", "title"]);
      if (line.image !== null) {
        expect(["alt", "url"]).toEqual(expect.arrayContaining(Object.keys(line.image as object)));
      }
    }
    // The nested objects, one level further: a label, never the operator's words.
    expect(Object.keys(body.order.cancellation as object).sort()).toEqual([
      "at",
      "by",
      "reason",
      "reasonKey",
    ]);
    if (body.order.deliverySlot !== null) {
      expect(Object.keys(body.order.deliverySlot as object).sort()).toEqual([
        "date",
        "endTime",
        "startTime",
      ]);
    }
    expect(body.tracker.orderNumber).toBe(order.orderNumber);
    // None of the excluded keys anywhere in the body, and none of their values.
    for (const key of [
      "id",
      "email",
      "shipTo",
      "invoiceNumber",
      "consentMethod",
      "agreedTerms",
      "couponCode",
      "walletAppliedCents",
      "lastPayment",
      "deliveryRequest",
      "currency",
    ]) {
      expect(body.order, key).not.toHaveProperty(key);
    }
    expect(res.body).not.toMatch(/Cents"|Minor"|"price/);
    expect(res.body).not.toContain("guest-p8@example.test");
    expect(res.body).not.toContain(PHONE);
  });

  it("P9 200 — an email proof still answers the full customer order", async () => {
    const order = await makeOrder({ email: "guest-p9@example.test", phone: PHONE });
    const res = await lookup({ orderNumber: order.orderNumber, email: "guest-p9@example.test" });
    expect(res.statusCode).toBe(200);
    const full = (res.json() as { order: Record<string, unknown> & { lines: object[] } }).order;
    for (const key of ["id", "email", "shipTo", "totalCents", "subtotalCents", "lastPayment"]) {
      expect(full, key).toHaveProperty(key);
    }
    expect(full.lines[0]).toHaveProperty("unitPriceCents");
    expect(full.lines[0]).toHaveProperty("lineTotalCents");
  });

  it("P6 404 — a failed phone lookup writes nothing", async () => {
    const order = await makeOrder({ phone: PHONE });
    const before = await prisma.orderEvent.count({ where: { orderId: order.id } });
    await lookup({ orderNumber: order.orderNumber, phone: "+393339999999" });
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(before);
  });
});

/**
 * 🔴 THE BUDGET PER PROOF, BESIDE THE ONE PER ADDRESS.
 *
 * Every try here comes from an address of its own, so the route's per-address
 * limit never fires and only the proof's budget can refuse. The tries that
 * race are fired together and awaited together (a rendezvous), never spaced
 * by a delay: what is asserted is that concurrent misses cannot pass the
 * limit, which a staggered run would not exercise.
 */
describe("POST /orders/lookup[/phone] — ten failed tries per phone, thirty per email, per hour", () => {
  const PHONE = "+393337654321";
  const LIMIT = GUEST_LOOKUP_FAILURES_PER_PHONE;
  const EMAIL_LIMIT = GUEST_LOOKUP_FAILURES_PER_EMAIL;
  const seen = (res: Awaited<ReturnType<typeof lookup>>) => ({
    status: res.statusCode,
    body: res.body,
    length: res.headers["content-length"],
    cache: res.headers["cache-control"],
  });
  /** `n` misses on `proof`, each from its own address, all in flight at once. */
  const missTogether = (n: number, proof: Record<string, string>) =>
    Promise.all(
      Array.from({ length: n }, (_, i) =>
        lookup({ orderNumber: `ORD-2999-${String(900000 + i)}`, ...proof }),
      ),
    );

  it("B1 404 — 🔴 ten misses from ten addresses on one phone, then the right pair is refused like a miss", async () => {
    expect(LIMIT).toBe(10);
    const order = await makeOrder({ email: "guest-b1@example.test", phone: PHONE });

    const misses = await missTogether(LIMIT, { phone: PHONE });
    expect(misses.map((res) => res.statusCode)).toEqual(Array(LIMIT).fill(404));

    const right = await lookup({ orderNumber: order.orderNumber, phone: PHONE });
    // Byte for byte the answer to a number nobody holds, on a phone nobody has tried.
    const miss = await lookup({ orderNumber: "ORD-2999-999999", phone: "+12025550147" });
    expect(miss.statusCode).toBe(404);
    expect(seen(right)).toEqual(seen(miss));

    // The buyer whose phone is being tried still has the email door.
    const byEmail = await lookup({ orderNumber: order.orderNumber, email: order.email });
    expect(byEmail.statusCode).toBe(200);
  });

  it("B2 200/404 — the boundary: nine misses leave the right pair open, the tenth closes it", async () => {
    const order = await makeOrder({ phone: PHONE });
    await missTogether(LIMIT - 1, { phone: PHONE });
    // Twice: the right pair answers, and gives back what it took, so the
    // second is still inside the budget. Counting the hit twice (the lookup
    // reads the order twice) would close it here.
    expect((await lookup({ orderNumber: order.orderNumber, phone: PHONE })).statusCode).toBe(200);
    expect((await lookup({ orderNumber: order.orderNumber, phone: PHONE })).statusCode).toBe(200);

    await missTogether(1, { phone: PHONE });
    expect((await lookup({ orderNumber: order.orderNumber, phone: PHONE })).statusCode).toBe(404);
  });

  it("B3 200 — the right pair never spends the budget, however often it is used", async () => {
    const order = await makeOrder({ phone: PHONE });
    // One after another: each try takes a hit up front and a match gives it
    // back, so tries IN FLIGHT do hold the budget until they answer. More than
    // ten at once on one phone is an attack, and is refused like one.
    for (let i = 0; i < LIMIT + 2; i += 1) {
      const res = await lookup({ orderNumber: order.orderNumber, phone: PHONE });
      expect(res.statusCode, `right pair ${i + 1}`).toBe(200);
    }
    await missTogether(LIMIT - 1, { phone: PHONE });
    expect((await lookup({ orderNumber: order.orderNumber, phone: PHONE })).statusCode).toBe(200);
  });

  it("B4 404 — the phone written five ways is one budget, not five", async () => {
    const order = await makeOrder({ phone: PHONE });
    const ways = ["+39 333 765 4321", "00393337654321", "+۳۹۳۳۳۷۶۵۴۳۲۱", "+39-333-7654321", PHONE];
    await Promise.all(
      Array.from({ length: LIMIT }, (_, i) =>
        lookup({ orderNumber: `ORD-2999-${String(900000 + i)}`, phone: ways[i % ways.length]! }),
      ),
    );
    expect((await lookup({ orderNumber: order.orderNumber, phone: PHONE })).statusCode).toBe(404);
  });

  it("B5 200/404 — the email door has thirty, the same way, and spending it leaves the phone door open", async () => {
    expect(EMAIL_LIMIT).toBe(30);
    const order = await makeOrder({ email: "guest-b5@example.test", phone: PHONE });
    // Another case is the same email, so the same budget. Twenty-nine misses
    // leave the right pair open: the phone's ten is not the email's number.
    const misses = await missTogether(EMAIL_LIMIT - 1, { email: "Guest-B5@Example.TEST" });
    expect(misses.map((res) => res.statusCode)).toEqual(Array(EMAIL_LIMIT - 1).fill(404));
    expect(
      (await lookup({ orderNumber: order.orderNumber, email: "guest-b5@example.test" })).statusCode,
    ).toBe(200);
    await missTogether(1, { email: "Guest-B5@Example.TEST" });
    const right = await lookup({ orderNumber: order.orderNumber, email: "guest-b5@example.test" });
    const miss = await lookup({ orderNumber: "ORD-2999-999999", email: "nobody@example.test" });
    expect(seen(right)).toEqual(seen(miss));
    expect((await lookup({ orderNumber: order.orderNumber, phone: PHONE })).statusCode).toBe(200);
  });

  it("B6 — the budget is stored under a keyed digest, never the phone or the email", async () => {
    await missTogether(1, { phone: PHONE });
    await missTogether(1, { email: "guest-b6@example.test" });
    const keys = await redis.keys(`${GUEST_LOOKUP_BUDGET_PREFIX}*`);
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(new RegExp(`^${GUEST_LOOKUP_BUDGET_PREFIX}(phone|email):[0-9a-f]{64}$`));
      expect(key).not.toContain("3337654321");
      expect(key).not.toContain("guest-b6");
    }
  });
});
