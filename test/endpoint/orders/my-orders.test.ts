import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Customer } from "./_fixtures.js";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * Endpoint QA — GET /me/orders/ and GET /me/orders/{id}  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/orders/GET_me_orders.md
 *            docs/endpoints/scenarios/orders/GET_me_orders_id.md
 * Depends on: POST /auth/otp/verify (the session), POST /checkout (the order).
 *
 * 🔴 THE TWO 404s ARE COMPARED TO EACH OTHER, NOT EACH CHECKED AGAINST 404.
 *
 * A stranger's order id and an id that never existed must be indistinguishable,
 * or the endpoint is an oracle for which order ids are real. Two separate
 * `toBe(404)` assertions pass against a system that returns two different
 * bodies, so the responses are compared instead — the shape #229 AC 6 used for
 * the tracker, applied to the read it hangs off.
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
const { aPictureIn, pictureAnswer } = await import("../../helpers/assets.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { makeCustomer, makeOrder } = await import("./_fixtures.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { PAYMENT_FAILURE_REASONS, paymentFailureMessageKey } =
  await import("../../../src/services/payments/payment-failure.js");
const { resolveMessage } = await import("../../../src/i18n/message-catalog.js");
const { shippingFixture } = await import("../../fixtures/shipping.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
});

const list = (customer: Customer, query = "") =>
  app.inject({ method: "GET", url: `/me/orders/${query}`, headers: { cookie: customer.cookie } });

describe("GET /me/orders/ — the customer's own order history", () => {
  it("S1 200 — lists the caller's orders, newest first, with the page metadata", async () => {
    const customer = await makeCustomer(app);
    const older = await makeOrder({ userId: customer.id, email: customer.email });
    const newer = await makeOrder({ userId: customer.id, email: customer.email });
    await prisma.order.update({
      where: { id: older.id },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });

    const res = await list(customer);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { orders: { id: string }[]; total: number; page: number };
    expect(body.total).toBe(2);
    expect(body.orders.map((order) => order.id)).toEqual([newer.id, older.id]);
    // A private history must never be cached by a shared proxy.
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("S2 200 — the empty history is an empty list, not a 404", async () => {
    const customer = await makeCustomer(app);
    const res = await list(customer);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ orders: [], total: 0 });
  });

  it("S3 200 — 🔴 another customer's order is absent, and absent from the total", async () => {
    const mine = await makeCustomer(app);
    const theirs = await makeCustomer(app);
    await makeOrder({ userId: mine.id, email: mine.email });
    const foreign = await makeOrder({ userId: theirs.id, email: theirs.email });

    const res = await list(mine);
    const body = res.json() as { orders: { id: string }[]; total: number };
    expect(body.orders.map((order) => order.id)).not.toContain(foreign.id);
    // The total as well as the rows: a list that filtered the page but counted
    // everything would still tell me how many orders my neighbour has.
    expect(body.total).toBe(1);
  });

  it("S4 200 — 🔴 a DRAFT an operator is still building is not in the history", async () => {
    const customer = await makeCustomer(app);
    await makeOrder({ userId: customer.id, email: customer.email });
    const draft = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "draft",
    });

    const body = (await list(customer)).json() as { orders: { id: string }[]; total: number };
    expect(body.orders.map((order) => order.id)).not.toContain(draft.id);
    expect(body.total).toBe(1);
  });

  it("S5 200 — the date filter narrows the rows AND the total together", async () => {
    const customer = await makeCustomer(app);
    await makeOrder({ userId: customer.id, email: customer.email });
    await makeOrder({ userId: customer.id, email: customer.email });

    const res = await list(customer, "?createdFrom=2999-01-01");
    const body = res.json() as { orders: unknown[]; total: number };
    // Both halves, deliberately. A `count` that does not take the same `where`
    // the `findMany` took reports rows the caller cannot reach — the shape #855
    // found on the wallet history, asserted here so this list cannot acquire it.
    expect(body.orders).toEqual([]);
    expect(body.total).toBe(0);
  });

  it("S6 200 — page and pageSize walk the history without repeating a row", async () => {
    const customer = await makeCustomer(app);
    for (let i = 0; i < 3; i += 1) {
      await makeOrder({ userId: customer.id, email: customer.email });
    }
    const first = (await list(customer, "?page=1&pageSize=2")).json() as {
      orders: { id: string }[];
      total: number;
    };
    const second = (await list(customer, "?page=2&pageSize=2")).json() as {
      orders: { id: string }[];
    };
    expect(first.total).toBe(3);
    expect(first.orders).toHaveLength(2);
    expect(second.orders).toHaveLength(1);
    expect(first.orders.map((o) => o.id)).not.toContain(second.orders[0]!.id);
  });

  it("S7 400 — the pagination bounds and an unknown parameter each name their field", async () => {
    const customer = await makeCustomer(app);
    expectValidationError(await list(customer, "?pageSize=0"), "pageSize");
    expectValidationError(await list(customer, "?pageSize=9999"), "pageSize");
    // `listQuerySchema` is `additionalProperties: false`, so a typo'd filter is
    // refused rather than silently ignored — which is the difference between
    // "your filter did nothing" and "your filter is misspelled".
    expectValidationError(await list(customer, "?statuss=paid"), "statuss");
  });

  it("S8 401 — no cookie and a garbage token are both refused", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/me/orders/" });
    expectError(anonymous, 401);
    const forged = await app.inject({
      method: "GET",
      url: "/me/orders/",
      headers: { cookie: "access_token=not-a-jwt" },
    });
    expectError(forged, 401);
  });

  it("S9 200 — 🔴 no payment secret and no credential material reaches the list", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: `pi_secret_${order.id}` },
    });

    const res = await list(customer);
    expectNoPii(res.json());
    // Named as well as scanned: `paymentIntentId` is not on the PII key list
    // because it is not a credential, and it is still the one field on this row
    // that must never leave the server.
    expect(res.body).not.toContain("pi_secret_");
    expect(res.body).not.toContain("paymentIntentId");
  });

  it("S10 200 — the response carries the per-route rate-limit ceiling", async () => {
    const customer = await makeCustomer(app);
    const res = await list(customer);
    // Read from the header rather than by exhausting the budget: the limiter's
    // state is not reset between tests the way the database is, so spending it
    // here would leave every later scenario in this file sharing the remainder.
    expect(Number(res.headers["x-ratelimit-limit"])).toBeGreaterThan(0);
  });
});

describe("GET /me/orders/{id} — one of the customer's own orders", () => {
  const read = (customer: Customer, id: string) =>
    app.inject({ method: "GET", url: `/me/orders/${id}`, headers: { cookie: customer.cookie } });

  it("S1 200 — reads an order, in two different states, with its lines", async () => {
    const customer = await makeCustomer(app);
    const pending = await makeOrder({ userId: customer.id, email: customer.email });
    const delivered = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "delivered",
      paid: true,
    });

    const first = await read(customer, pending.id);
    expect(first.statusCode).toBe(200);
    expect(first.json().order).toMatchObject({
      id: pending.id,
      orderNumber: pending.orderNumber,
      status: "pending_payment",
      totalCents: 12000,
    });
    expect(first.json().order.lines).toHaveLength(1);

    const second = await read(customer, delivered.id);
    expect(second.statusCode).toBe(200);
    expect(second.json().order.status).toBe("delivered");
    expect(second.json().order.paidAt).toBeTruthy();
  });

  it("S2 404 — 🔴 a stranger's order and an id that never existed are the same answer", async () => {
    const mine = await makeCustomer(app);
    const theirs = await makeCustomer(app);
    const foreign = await makeOrder({ userId: theirs.id, email: theirs.email });

    const cross = await read(mine, foreign.id);
    const nowhere = await read(mine, "cmnot0000000000000000000");
    expectError(cross, 404, "NOT_FOUND");
    // Compared, not each checked: two different bodies would tell an attacker
    // which ids are real, and two `toBe(404)` assertions would not notice.
    expect(cross.statusCode).toBe(nowhere.statusCode);
    expect(cross.body).toBe(nowhere.body);
  });

  it("S3 404 — an id that is not an identifier at all is a 404, never a 500", async () => {
    const customer = await makeCustomer(app);
    const res = await read(customer, "../../etc/passwd");
    expect([404, 400]).toContain(res.statusCode);
    expect(res.statusCode).not.toBe(500);
  });

  it("S4 404 — 🔴 a DRAFT is refused to the customer it belongs to", async () => {
    const customer = await makeCustomer(app);
    const draft = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "draft",
    });
    // Their own order, and still 404: `customerVisible` is a property of the
    // STATE, so an operator's half-built order is not visible to the person it
    // is being built for.
    expectError(await read(customer, draft.id), 404, "NOT_FOUND");
  });

  it("S5 401 — no cookie and a garbage token are both refused", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    expectError(await app.inject({ method: "GET", url: `/me/orders/${order.id}` }), 401);
    expectError(
      await app.inject({
        method: "GET",
        url: `/me/orders/${order.id}`,
        headers: { cookie: "access_token=not-a-jwt" },
      }),
      401,
    );
  });

  it("S6 200 — 🔴 `events` is absent, and absent because the schema strips it", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    // The row HAS events — `createOrder` writes `created` — so the assertion is
    // about the projection rather than about an empty table (M50 T50.8, #229).
    const stored = await prisma.orderEvent.count({ where: { orderId: order.id } });
    expect(stored).toBeGreaterThan(0);

    const res = await read(customer, order.id);
    expect(res.json().order).not.toHaveProperty("events");
  });

  it("S6b 200 🔒 — no operator's id and no operator's written reason (F-065)", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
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

    const res = await read(customer, order.id);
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

  it("S7 200 — no payment secret and no credential material reaches the read", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: `pi_secret_${order.id}` },
    });
    const res = await read(customer, order.id);
    expectNoPii(res.json());
    expect(res.body).not.toContain("pi_secret_");
  });

  it("S8 200 — the operator-only handover fields never reach the customer's shape", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "delivered",
      paid: true,
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { handedOverAt: new Date(), handedOverTo: "The concierge, Mr Babbage" },
    });

    const res = await read(customer, order.id);
    // `handedOverAt` is theirs — it is their delivery. `handedOverTo` is
    // frequently a third party's name and is operator-only (D50.7).
    expect(res.json().order.handedOverAt).toBeTruthy();
    expect(res.json().order).not.toHaveProperty("handedOverTo");
    expect(res.body).not.toContain("Babbage");
  });

  it("200 — who recorded the consent, and how, is the operator's to read", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "delivered",
      paid: true,
    });
    await prisma.order.update({
      where: { id: order.id },
      data: {
        consentAcceptedAt: new Date(),
        consentDocVersion: "terms-read-out",
        consentMethod: "operator_recorded",
        consentChannel: "phone",
        consentRecordedByUserId: "the-operator",
      },
    });

    const res = await read(customer, order.id);
    expect(res.json().order.consentMethod).toBe("operator_recorded");
    for (const field of [
      "consentAcceptedAt",
      "consentDocVersion",
      "consentChannel",
      "consentRecordedByUserId",
    ]) {
      expect(res.json().order).not.toHaveProperty(field);
    }
  });
});

describe("GET /me/orders/ and /{id} — what an order page reads without another call", () => {
  const read = (customer: Customer, id: string, locale = "en") =>
    app.inject({
      method: "GET",
      url: `/me/orders/${id}`,
      headers: { cookie: customer.cookie, "accept-language": locale },
    });
  interface ViewLine {
    id: string;
    quantity: number;
    unitPriceCents: number;
    lineTotalCents: number;
    variant: { productUnitId: string; optionValues: Record<string, unknown> } | null;
    slug: string | null;
    image: { url: string; alt?: string } | null;
  }
  interface View {
    status: string;
    statusCategory: string;
    statusLabel: string;
    lastPayment: Record<string, unknown> | null;
    deliverySlot: { date: string; startTime: string; endTime: string } | null;
    lines: ViewLine[];
  }
  const viewOf = (res: { json: () => unknown }) => (res.json() as { order: View }).order;

  /** A published product sold by variant, with one variant, a picture and its line on the order. */
  async function variantLine(orderId: string) {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const translationGroupId = `grp-${Math.random().toString(36).slice(2)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Scarf",
        slug: "wool-scarf",
        status: "PUBLISHED",
        translationGroupId,
        data: {
          product_media: [
            { role: "product", image: { url: "https://cdn.test/s.jpg", alt: "A scarf" } },
          ],
        },
      },
    });
    const unit = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId,
        optionValues: { size: "M" },
        optionSignature: "size=M",
        isImplicit: false,
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
    await prisma.orderLine.updateMany({
      where: { orderId },
      data: {
        productEntryId: entry.id,
        productUnitId: unit.id,
        quantity: 3,
        unitPriceCents: 4_000,
      },
    });
    return { entry, unit };
  }

  it("S11 200 — the state's group and its name in the reader's language", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });

    const en = viewOf(await read(customer, order.id));
    expect(en).toMatchObject({
      status: "pending_payment",
      statusCategory: "PENDING",
      statusLabel: "Awaiting payment",
    });
    const fa = viewOf(await read(customer, order.id, "fa"));
    expect(fa.statusCategory).toBe("PENDING");
    expect(fa.statusLabel).not.toBe(en.statusLabel);
    expect(fa.statusLabel.length).toBeGreaterThan(0);

    const cancelled = await makeOrder({ userId: customer.id, stateKey: "cancelled" });
    expect(viewOf(await read(customer, cancelled.id)).statusCategory).toBe("CANCELLED");
  });

  it("S12 200 — the latest payment attempt, with no gateway id; null before any", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    expect(viewOf(await read(customer, order.id)).lastPayment).toBeNull();

    const attempt = (status: "FAILED" | "PENDING", at: Date, code: string) =>
      prisma.paymentTransaction.create({
        data: {
          providerKey: "offline",
          amountMinor: 12_000,
          currencyCode: "EUR",
          status,
          relatedType: "order",
          relatedId: order.id,
          userId: customer.id,
          trackingCode: code,
          providerRef: `secret-ref-${code}`,
          createdAt: at,
          ...(status === "FAILED" ? { failedAt: at } : {}),
        },
      });
    const failed = await attempt("FAILED", new Date(Date.now() - 60_000), "PAY-OLD");
    expect(viewOf(await read(customer, order.id)).lastPayment).toEqual({
      transactionId: failed.id,
      status: "FAILED",
      trackingCode: "PAY-OLD",
      method: { key: "offline", label: expect.any(String) },
      failedAt: failed.failedAt!.toISOString(),
      cancelledAt: null,
      // Offline and closed as failed: an operator refused it, and wrote nothing.
      failure: {
        reasonKey: "refused_by_shop",
        reason: "The shop did not accept the payment receipt.",
        rejectionReason: null,
      },
    });
    const retried = await attempt("PENDING", new Date(), "PAY-NEW");
    const res = await read(customer, order.id);
    expect(viewOf(res).lastPayment).toMatchObject({ transactionId: retried.id, status: "PENDING" });
    expect(res.body).not.toContain("secret-ref-");

    // The list carries the same, for every order on the page.
    const listed = (await list(customer)).json() as { orders: View[] };
    expect(listed.orders[0]!.lastPayment).toMatchObject({ transactionId: retried.id });
  });

  it("S12b 200 — 🔒 why the latest payment did not go through, from a closed list, in the reader's language", async () => {
    const customer = await makeCustomer(app);
    const failureOf = async (
      row: Partial<Prisma.PaymentTransactionUncheckedCreateInput>,
      language = "en",
    ) => {
      const order = await makeOrder({ userId: customer.id, email: customer.email });
      await prisma.paymentTransaction.create({
        data: {
          providerKey: "zarinpal",
          amountMinor: 12_000,
          currencyCode: "EUR",
          status: "FAILED",
          relatedType: "order",
          relatedId: order.id,
          userId: customer.id,
          providerRef: `ref-${order.id}`,
          ...row,
        },
      });
      const res = await app.inject({
        method: "GET",
        url: `/me/orders/${order.id}`,
        headers: { cookie: customer.cookie, "accept-language": language },
      });
      expect(res.statusCode, res.body).toBe(200);
      return { failure: viewOf(res).lastPayment!.failure as Failure | null, body: res.body };
    };
    type Failure = { reasonKey: string; reason: string; rejectionReason: string | null };
    const keyOf = async (row: Parameters<typeof failureOf>[0]) =>
      (await failureOf(row)).failure?.reasonKey ?? null;

    expect(await keyOf({})).toBe("declined");
    expect(await keyOf({ providerRef: null })).toBe("not_started");
    expect(await keyOf({ reason: "payment.recheck.window_ended" })).toBe("expired");
    expect(
      await keyOf({
        reason: "payment.recheck.unresolved",
        opsFlag: "payments.recheck_unresolved",
      }),
    ).toBe("no_answer");
    // The desk looked it up and found no money: nobody is checking it any more.
    expect(await keyOf({ reason: "payment.recheck.unresolved" })).toBe("expired");
    // The money may have moved: never "declined, pay again".
    expect(await keyOf({ opsFlag: "payments.amount_mismatch" })).toBe("under_review");
    expect(await keyOf({ status: "CANCELLED" })).toBe("abandoned");
    for (const status of ["PENDING", "CLAIMED", "CONFIRMED"] as const) {
      expect(await keyOf({ status }), status).toBeNull();
    }

    // The system's own note on a cancelled attempt is not the payer's to read.
    const withdrawn = await failureOf({ status: "CANCELLED", reason: "internal: amount changed" });
    expect(withdrawn.failure).toMatchObject({ reasonKey: "withdrawn", rejectionReason: null });
    expect(withdrawn.body).not.toContain("internal: amount changed");

    // The operator's words to the payer, as they were written; the sentence in the reader's language.
    const refused = await failureOf(
      { providerKey: "offline", reason: "The receipt is unreadable" },
      "fa",
    );
    expect(refused.failure).toEqual({
      reasonKey: "refused_by_shop",
      reason: "فروشگاه رسید پرداخت را نپذیرفت.",
      rejectionReason: "The receipt is unreadable",
    });
  });

  it("every reason a payment fails for has its sentence, in English and in Persian", () => {
    for (const key of PAYMENT_FAILURE_REASONS) {
      const messageKey = paymentFailureMessageKey(key);
      const [en, fa] = ["en", "fa"].map((locale) => resolveMessage(messageKey, locale));
      expect(en, key).not.toBe(messageKey);
      expect(fa, key).not.toBe(en);
    }
  });

  it("S13 200 — the delivery seat the order holds; a released one is no delivery", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    expect(viewOf(await read(customer, order.id)).deliverySlot).toBeNull();

    const { methods } = await shippingFixture();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: methods.express, startTime: "09:00", endTime: "12:00", capacity: 5 },
    });
    const booking = await prisma.slotBooking.create({
      data: { slotId: slot.id, slotDate: "2027-01-15", orderId: order.id },
    });
    expect(viewOf(await read(customer, order.id)).deliverySlot).toEqual({
      date: "2027-01-15",
      startTime: "09:00",
      endTime: "12:00",
    });
    await prisma.slotBooking.update({ where: { id: booking.id }, data: { status: "RELEASED" } });
    expect(viewOf(await read(customer, order.id)).deliverySlot).toBeNull();
  });

  it("S14 200 — a line names its variant, the product's page and picture, and what it is charged", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const { entry, unit } = await variantLine(order.id);

    const [line] = viewOf(await read(customer, order.id)).lines;
    expect(line).toMatchObject({
      quantity: 3,
      unitPriceCents: 4_000,
      lineTotalCents: 12_000,
      variant: { productUnitId: unit.id, optionValues: { size: "M" } },
      slug: "wool-scarf",
      image: { url: "https://cdn.test/s.jpg", alt: "A scarf" },
    });

    const assetId = await aPictureIn(ROOT_ORGANIZATION_ID);
    await prisma.entry.update({
      where: { id: entry.id },
      data: { data: { featured_image: { assetId } } },
    });
    expect(viewOf(await read(customer, order.id)).lines[0]!.image).toEqual(pictureAnswer(assetId));

    // An agreed price is what the line is charged.
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { overriddenUnitPriceCents: 3_000 },
    });
    expect(viewOf(await read(customer, order.id)).lines[0]!.lineTotalCents).toBe(9_000);

    // The product unpublished: the line stays the order's, the page and picture go.
    await prisma.entry.update({ where: { id: entry.id }, data: { status: "DRAFT" } });
    expect(viewOf(await read(customer, order.id)).lines[0]).toMatchObject({
      slug: null,
      image: null,
      variant: { productUnitId: unit.id },
    });
  });

  it("S15 200 — a line of a product without variants has none, and the guest lookup reads the same", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: null, email: "guest-view@example.test" });
    void customer;
    const res = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      remoteAddress: "203.0.113.77",
      payload: { orderNumber: order.orderNumber, email: "guest-view@example.test" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const view = (res.json() as { order: View }).order;
    expect(view).toMatchObject({
      statusCategory: "PENDING",
      lastPayment: null,
      deliverySlot: null,
    });
    expect(view.lines[0]).toMatchObject({
      variant: null,
      slug: null,
      image: null,
      lineTotalCents: 12_000,
    });
  });
});

describe("GET /me/orders/?category= and /me/orders/counts — the tabs of an order history", () => {
  /** One order in each of four states, and a draft the list does not show. */
  async function history(customer: Customer) {
    const pending = await makeOrder({ userId: customer.id, email: customer.email });
    const paid = await makeOrder({ userId: customer.id, stateKey: "paid", paid: true });
    const shipped = await makeOrder({ userId: customer.id, stateKey: "shipped", paid: true });
    const cancelled = await makeOrder({ userId: customer.id, stateKey: "cancelled" });
    await makeOrder({ userId: customer.id, stateKey: "draft" });
    return { pending, paid, shipped, cancelled };
  }
  const idsOf = (res: { json: () => unknown }) =>
    (res.json() as { orders: { id: string }[] }).orders.map((order) => order.id).sort();

  it("S11 200 — one group, then two: the rows and the total narrow together", async () => {
    const customer = await makeCustomer(app);
    const { pending, paid, shipped, cancelled } = await history(customer);
    await makeOrder({ userId: (await makeCustomer(app)).id, stateKey: "paid", paid: true });

    const processing = await list(customer, "?category=PROCESSING");
    expect(processing.statusCode, processing.body).toBe(200);
    expect(idsOf(processing)).toEqual([paid.id, shipped.id].sort());
    expect(processing.json().total).toBe(2);

    const two = await list(customer, "?category=PENDING,CANCELLED");
    expect(idsOf(two)).toEqual([pending.id, cancelled.id].sort());
    expect(idsOf(await list(customer, "?category=REFUNDED"))).toEqual([]);
  });

  it("S12 400 — a group the workflow does not have, and an empty list, name `category`", async () => {
    const customer = await makeCustomer(app);
    expectValidationError(await list(customer, "?category=SHIPPED"), "category");
    expectValidationError(await list(customer, "?category=PENDING,"), "category");
  });

  it("S1 200 — the counts per group, zero included, and the total the list shows", async () => {
    const customer = await makeCustomer(app);
    await history(customer);
    await makeOrder({ userId: (await makeCustomer(app)).id });

    const res = await app.inject({
      method: "GET",
      url: "/me/orders/counts",
      headers: { cookie: customer.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      counts: { PENDING: 1, PROCESSING: 2, COMPLETED: 0, CANCELLED: 1, REFUNDED: 0 },
      total: 4,
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
    // The all tab's count is the list's total.
    expect((await list(customer)).json().total).toBe(4);
  });

  it("S2 401 — the counts need a session", async () => {
    const res = await app.inject({ method: "GET", url: "/me/orders/counts" });
    expect(res.statusCode).toBe(401);
  });
});
