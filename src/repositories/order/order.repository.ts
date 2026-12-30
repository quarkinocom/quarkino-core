import { emit } from "../../services/events/emit.js";
import { ORDER_PLACED } from "../../modules/commerce/public/events.js";
import { randomInt } from "node:crypto";
import { prisma, witnessRawRead } from "../../database/prisma.js";
import type { OrgReach } from "../../services/authz/org-reach.js";
import { captureChange } from "../../services/history/capture.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { Prisma, type Order } from "../../generated/prisma/client.js";
import type { DeliveryType, OrderStateCategory } from "../../generated/prisma/enums.js";
import {
  getOrderNumberFormat,
  getOrderNumberPrefix,
} from "../../services/settings/site-identity.js";
import { reportsChanged } from "../../services/reports/invalidation.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { DEFAULT_PRODUCT_KIND } from "../../services/catalog/product-kind.js";
import { RETURN_BY_HAND_REF } from "../../services/order/money-by-hand.js";

export const orderInclude = {
  // Ordered explicitly (M39 T39.3b AC8). Prisma leaves an unordered relation to
  // Postgres, which is free to return the rows however it likes — and a
  // discount allocated across lines by `Money.allocate` uses their ORDER to
  // place the remainder. An unordered read therefore produces a different
  // (still correct, still summing) allocation on different days, which is the
  // kind of drift nobody would ever trace back to a missing `orderBy`.
  lines: { orderBy: { id: "asc" } },
  events: { orderBy: { createdAt: "asc" } },
  // The codes a DRAFT is carrying (M39 T39.1f), in application order — which is
  // what makes a multi-code total reproducible. Empty on every order that is
  // not a draft, so nothing else pays for it.
  coupons: { orderBy: [{ appliedAt: "asc" }, { couponId: "asc" }] },
  // The terms version the order was placed under (F-522), for `agreedTerms`.
  termsVersion: {
    select: {
      id: true,
      version: true,
      effectiveAt: true,
      document: { select: { key: true } },
    },
  },
} satisfies Prisma.OrderInclude;

export type OrderWithDetail = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

/**
 * The include every read of a full order must use, exported so the one write
 * path outside this file (`transitionOrder`) cannot drift from it.
 */
export const ORDER_DETAIL_INCLUDE = orderInclude;

/**
 * The alphabet the random end of a `sequence` number is drawn from (#875).
 *
 * Crockford-style: no `I`, `L`, `O`, `U`, `0` or `1`, because this number is
 * read off a screen, typed into a form and dictated over a telephone, and a
 * character somebody can misread is a support ticket. 30 symbols over 5
 * positions is ~24 million, against a lookup ceiling of ten attempts per ten
 * minutes per address.
 */
const NUMBER_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const NUMBER_ENTROPY_LENGTH = 5;

function randomOrderSuffix(): string {
  let out = "";
  for (let i = 0; i < NUMBER_ENTROPY_LENGTH; i += 1) {
    out += NUMBER_ALPHABET[randomInt(NUMBER_ALPHABET.length)];
  }
  return out;
}

/**
 * How the next orders are numbered: the instance's `order_number_format`.
 *
 * - `digits` (the default): eight random digits, the first not a zero, with no
 *   prefix and no year. A customer reads it out and types it back.
 * - `sequence`: `<prefix><year>-<6-digit count>-<5 random>`. The count is of the
 *   rows sharing the SAME prefix, so an instance that changes its prefix starts
 *   a fresh run under the new one, and numbers of the other form are not in it.
 *
 * ## 🔴 Why neither can be derived from a neighbour's (#875)
 *
 * `POST /orders/lookup` authenticates a guest on their email and this number.
 * While the number was a running count, that pair was one address that is not
 * secret plus an INDEX that is not secret: anybody holding one order number held
 * the whole range, and a successful guess returns the full delivery address of a
 * named buyer. So `sequence` carries five random characters (~24 million) after
 * its ordinal, and `digits` is random throughout.
 *
 * ## The lookup's limits over eight digits
 *
 * There are 9 x 10^7 numbers, nearly four times what the suffix has, and a guess
 * has to name one order together with ITS email or phone. A guesser gets ten tries
 * per ten minutes from one address, and from any number of addresses thirty
 * failures an hour against one email and ten against one phone
 * (`guest-lookup-budget.ts`). A whole year at the email's limit is 262,800
 * tries, a chance of about 0.3% at one buyer's one order; at the phone's,
 * 0.1%, for an answer with no address in it. The limits hold as they are.
 *
 * Invoice, credit-note and return numbers are separate sequences and untouched.
 */
export type OrderNumbering = { format: "digits" } | { format: "sequence"; prefix: string };

/**
 * 🔴 #126 — read by the CALLER, before its transaction opens (`createOrder` and
 * `finaliseDraftOrder` do). It was read through the shared pool, from inside the
 * order's interactive transaction: each concurrent order then held one connection
 * while asking for a second, and with as many of them as the pool has connections
 * every one waited on the others until the transaction timed out and the caller
 * answered 500.
 */
export async function orderNumbering(): Promise<OrderNumbering> {
  if ((await getOrderNumberFormat()) === "digits") return { format: "digits" };
  return {
    format: "sequence",
    prefix: `${await getOrderNumberPrefix()}${new Date().getFullYear()}-`,
  };
}

/** Eight digits, the first 1 to 9: `node:crypto`, never `Math.random`. */
const FIRST_DIGIT_NUMBER = 10_000_000;
const DIGIT_NUMBERS_END = 100_000_000;
/** How many random numbers are looked up before giving up: each is taken once in 9 x 10^7 per order. */
const DIGIT_NUMBER_TRIES = 10;

/**
 * A number no order has. A random one is looked up before it is written: the
 * caller's own transaction may be the one this runs in, and there a unique
 * violation is not a retry, PostgreSQL has aborted the whole of it. The unique
 * constraint keeps the last word, for two orders that draw one number at once.
 */
async function nextOrderNumber(
  tx: Prisma.TransactionClient,
  numbering: OrderNumbering,
): Promise<string> {
  if (numbering.format === "sequence") {
    const { prefix } = numbering;
    const count = await tx.order.count({ where: { orderNumber: { startsWith: prefix } } });
    return `${prefix}${String(count + 1).padStart(6, "0")}-${randomOrderSuffix()}`;
  }
  for (let attempt = 0; attempt < DIGIT_NUMBER_TRIES; attempt += 1) {
    const orderNumber = String(randomInt(FIRST_DIGIT_NUMBER, DIGIT_NUMBERS_END));
    const taken = await tx.order.findUnique({ where: { orderNumber }, select: { id: true } });
    if (!taken) return orderNumber;
  }
  throw new Error("Failed to find a free order number.");
}

export interface CreateOrderLineInput {
  productEntryId?: string | null;
  /**
   * Which UNIT was sold (M38 T38.1d AC5), recorded ALONGSIDE the snapshot
   * below, never instead of any of it. An order has to keep reproducing its own
   * numbers after the unit is renamed, re-optioned or withdrawn — which is why
   * `title`, `reference` and `unitPriceCents` are still frozen here, and why
   * the FK is RESTRICT rather than SET NULL.
   */
  productUnitId?: string | null;
  /** How many, in the unit's declared increment. Omitted means 1. */
  quantity?: number;
  title: string;
  reference?: string | null;
  unitPriceCents: number;
  /** The line's frozen share of the order's money (M29 T29.14). */
  netCents?: number | null;
  taxCents?: number | null;
  taxClassKey?: string | null;
  /**
   * What was sold: `PHYSICAL` | `DIGITAL` | `SERVICE` (M29 T29.15). Omitted ⇒
   * `PHYSICAL`, which every order placed before that task actually was.
   */
  kind?: string;
  /** Where the line came from; omitted ⇒ `catalogue`. `gift_packaging` for the basket's wrapping. */
  origin?: string;
}

export interface CreateOrderInput {
  /** The operator who opened it at the desk (F-515); null for every storefront order. */
  createdByAdminId?: string | null;
  /** The account in `userId` places this order itself, signed in (`Order.customerActedAt`). */
  placedByOwner?: boolean;
  /**
   * The guest's credential for this order (#862) — the SHA-256 of the
   * `cart_token` it was placed from. Null for a user order, which has an owner,
   * and null for the order desk, where the operator IS the authorisation.
   */
  guestTokenHash?: string | null;
  /** The basket the order is placed from, emptied of it when it is paid (F-130). */
  cartId?: string | null;
  /**
   * The organisation this order is a sale BY (#707).
   *
   * Derived by the caller rather than defaulted here, and required rather than
   * optional, because the column carries `@default("org_root")` — an omission
   * writes root just as surely as the constant this replaced, and only the type
   * can tell the two apart. `listOrdersPage` has narrowed by the acting
   * organisation for some time, so every order written to root was invisible to
   * the tenant that made the sale.
   *
   * The two callers answer differently and both are right: the desk takes the
   * administrator's acting organisation, and checkout takes the CART's —
   * because a storefront request carries no acting organisation, and the order
   * belongs wherever the basket it came from does. That leaves exactly one
   * unanswered question (which organisation a guest cart belongs to, #712)
   * instead of two.
   */
  organizationId: string;
  userId?: string | null;
  /** The order's contact: at least one of the two (#68). */
  email: string | null;
  phone?: string | null;
  /** The workflow's entry state; the caller resolves it (M29 T29.13). */
  stateKey?: string;
  workflowVersion?: number;
  /** Placed by somebody entitled to priority handling (M63 T63.5, #526). */
  priorityHandling?: boolean;
  currency?: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  netCents: number;
  vatCents: number;
  shippingVatInclusive: boolean;
  couponCode?: string | null;
  giftPackaging: boolean;
  deliveryRequest?: string | null;
  deliveryType: DeliveryType;
  shippingMethodTitle?: string | null;
  shippingCourier?: string | null;
  shipTo?: Prisma.InputJsonValue | null;
  consentAcceptedAt?: Date | null;
  consentDocVersion?: string | null;
  /** The version of the terms document the order was placed under (F-522). */
  termsVersionId?: string | null;
  /** The rules that produced this order's money, frozen (M29 T29.14). */
  rulesSnapshot?: Prisma.InputJsonValue;
  taxBreakdown?: Prisma.InputJsonValue;
  taxSnapshot?: Prisma.InputJsonValue;
  /** The method's per-method form answers, snapshotted (M29 T29.22). */
  deliveryFormAnswers?: Prisma.InputJsonValue | null;
  /** Store credit applied to this order + the hold to settle later (M29 T29.17c). */
  walletId?: string | null;
  walletHoldId?: string | null;
  walletAppliedCents?: number;
  /**
   * A number to use instead of the next one (M39 T39.1b).
   *
   * A DRAFT takes a `DRAFT-…` number rather than a real one, and gets its real
   * one at finalisation. Without this an abandoned draft would burn a number
   * and, in the `sequence` format, leave a gap an accountant reads as a deleted order.
   */
  orderNumber?: string;
  /** When an unfinished draft stops being kept (M39 T39.1b). */
  expiresAt?: Date | null;
  /** The language this order was placed in (M39 T39.1h). */
  locale?: string | null;
  lines: CreateOrderLineInput[];
}

/**
 * Work to run inside the order-creation transaction once the row exists but
 * before it commits (M29 T29.22 — atomic delivery-slot booking). Throwing from
 * here rolls the whole order back, so a full slot never leaves an orphan order.
 */
export interface CreateOrderHooks {
  afterCreate?: (tx: Prisma.TransactionClient, order: OrderWithDetail) => Promise<void>;
}

/**
 * Creates an order + its lines + a "created" event in one transaction, with a
 * collision-safe order number (retries if two concurrent creates race for the
 * same number). An optional `afterCreate` hook runs in the SAME transaction —
 * checkout books the delivery slot there so both commit or neither does.
 */
export async function createOrder(
  input: CreateOrderInput,
  hooks: CreateOrderHooks = {},
): Promise<OrderWithDetail> {
  const numbering = input.orderNumber ? null : await orderNumbering();
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const created = await prisma.$transaction(async (tx) => {
        const orderNumber = input.orderNumber ?? (await nextOrderNumber(tx, numbering!));
        const order = await tx.order.create({
          data: {
            organizationId: input.organizationId,
            orderNumber,
            userId: input.userId ?? null,
            customerActedAt: input.placedByOwner && input.userId ? new Date() : null,
            email: input.email,
            phone: input.phone ?? null,
            // 🔴 This whitelist is not a spread: a field added to
            // `CreateOrderInput` and not added HERE is dropped in silence and
            // typechecks perfectly. #862 was written once without this line, and
            // the symptom was every guest order refusing its own guest — which
            // is at least loud. `updateAdminCredentials` carries the same
            // warning for the same reason.
            guestTokenHash: input.guestTokenHash ?? null,
            cartId: input.cartId ?? null,
            ...(input.stateKey ? { stateKey: input.stateKey } : {}),
            ...(input.workflowVersion ? { workflowVersion: input.workflowVersion } : {}),
            ...(input.priorityHandling ? { priorityHandling: true } : {}),
            currency: input.currency ?? "EUR",
            subtotalCents: input.subtotalCents,
            discountCents: input.discountCents,
            shippingCents: input.shippingCents,
            totalCents: input.totalCents,
            netCents: input.netCents,
            vatCents: input.vatCents,
            shippingVatInclusive: input.shippingVatInclusive,
            couponCode: input.couponCode ?? null,
            giftPackaging: input.giftPackaging,
            deliveryRequest: input.deliveryRequest ?? null,
            deliveryType: input.deliveryType,
            shippingMethodTitle: input.shippingMethodTitle ?? null,
            shippingCourier: input.shippingCourier ?? null,
            ...(input.shipTo != null ? { shipTo: input.shipTo } : {}),
            consentAcceptedAt: input.consentAcceptedAt ?? null,
            consentDocVersion: input.consentDocVersion ?? null,
            termsVersionId: input.termsVersionId ?? null,
            walletId: input.walletId ?? null,
            walletHoldId: input.walletHoldId ?? null,
            walletAppliedCents: input.walletAppliedCents ?? 0,
            expiresAt: input.expiresAt ?? null,
            createdByAdminId: input.createdByAdminId ?? null,
            locale: input.locale ?? null,
            ...(input.rulesSnapshot !== undefined ? { rulesSnapshot: input.rulesSnapshot } : {}),
            ...(input.taxBreakdown !== undefined ? { taxBreakdown: input.taxBreakdown } : {}),
            ...(input.taxSnapshot !== undefined ? { taxSnapshot: input.taxSnapshot } : {}),
            ...(input.deliveryFormAnswers != null
              ? { deliveryFormAnswers: input.deliveryFormAnswers }
              : {}),
            lines: {
              create: input.lines.map((l) => ({
                productEntryId: l.productEntryId ?? null,
                productUnitId: l.productUnitId ?? null,
                quantity: l.quantity ?? 1,
                title: l.title,
                reference: l.reference ?? null,
                unitPriceCents: l.unitPriceCents,
                netCents: l.netCents ?? null,
                taxCents: l.taxCents ?? null,
                taxClassKey: l.taxClassKey ?? null,
                kind: l.kind ?? DEFAULT_PRODUCT_KIND,
                ...(l.origin ? { origin: l.origin } : {}),
              })),
            },
            events: {
              create: {
                type: "created",
                messageKey: "order.event.created",
                params: { orderNumber },
              },
            },
          },
          include: orderInclude,
        });
        if (hooks.afterCreate) await hooks.afterCreate(tx, order);
        // The fact, with the order (M76 T76.3). After the hook: a slot the hook
        // could not book rolls both back, and nothing is stated.
        await emit(tx, ORDER_PLACED, {
          orderId: order.id,
          organizationId: order.organizationId,
        });
        return order;
      });
      // A new order lands in whatever period its `paidAt` names — which may be
      // a closed one (M43 T43.1c AC4). Cached answers for this organisation's
      // orders are retired.
      await reportsChanged(created.organizationId, "orders");
      return created;
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    }
  }
  throw new Error("Failed to allocate a unique order number.");
}

// --- finders ---------------------------------------------------------------

export function findOrderById(id: string): Promise<OrderWithDetail | null> {
  return prisma.order.findUnique({ where: { id }, include: orderInclude });
}

/**
 * One order, narrowed by the acting organisation (#850, #1052).
 *
 * `Order` is declared `scoped()`, `GET /admin/orders/` narrows, and every
 * by-id handler beside it did not — so an operator could read, CLOSE and
 * REOPEN another organisation's orders by naming one. An order id is not a
 * secret: it is on invoices, payment links, support threads and the buyer's
 * own email.
 *
 * The unscoped sibling above stays, and it has to: checkout, the Stripe
 * webhook and the workflow engine act as the system or as the buyer and have
 * no acting organisation at all. What was wrong was not that it exists but
 * that the operator paths reached for it. The narrowing is applied ONCE, at
 * the point an id first arrives from a request, and everything below works
 * from the row it returned.
 */
export function findOrderInOrganization(
  id: string,
  access: OrgReach,
): Promise<OrderWithDetail | null> {
  return prisma.order.findFirst({
    where: { id, ...whereForOrg(access.orgScope, access.organizationId) },
    include: orderInclude,
  });
}

/**
 * The delivery seat each of `orderIds` holds, by order: its date and its band.
 * A released seat (a cancelled order's) is not a delivery and is absent. The
 * seat and its band in one statement: a relation is a second one (#334).
 */
export async function findBookedSlotsForOrders(
  orderIds: readonly string[],
): Promise<Map<string, { date: string; startTime: string; endTime: string }>> {
  if (orderIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    { id: string; orderId: string; date: string; startTime: string; endTime: string }[]
  >`
    SELECT seat."id", seat."order_id" AS "orderId", seat."slot_date" AS "date",
           band."start_time" AS "startTime", band."end_time" AS "endTime"
      FROM "slot_bookings" AS seat
      JOIN "shipping_slots" AS band ON band."id" = seat."slot_id"
     WHERE seat."order_id" IN (${Prisma.join([...orderIds])}) AND seat."status" = 'BOOKED'`;
  witnessRawRead("SlotBooking", rows);
  return new Map(
    rows.map(({ orderId, date, startTime, endTime }) => [orderId, { date, startTime, endTime }]),
  );
}

/**
 * The slot each of `orders` names with its date, by order, whether or not a seat
 * is booked: a draft's choice (#358). One with no date, or a slot since deleted, is absent.
 */
export async function findChosenSlots(
  orders: readonly Pick<OrderWithDetail, "id" | "deliverySlotId" | "deliveryDate">[],
): Promise<Map<string, { date: string; startTime: string; endTime: string }>> {
  const ids = orders.flatMap((order) => order.deliverySlotId ?? []);
  if (ids.length === 0) return new Map();
  const slots = await prisma.shippingSlot.findMany({
    where: { id: { in: ids } },
    select: { id: true, startTime: true, endTime: true },
  });
  const byId = new Map(slots.map(({ id, ...band }) => [id, band]));
  return new Map(
    orders.flatMap((order) => {
      const band = byId.get(order.deliverySlotId ?? "");
      return band && order.deliveryDate
        ? [[order.id, { date: order.deliveryDate, ...band }] as const]
        : [];
    }),
  );
}

/**
 * Every code each of `orders` carries, in the order they were put on: a draft's
 * own list, or a placed order's claims that still stand (#348). The claims and
 * their codes in one statement, and the drafts' codes only where there is one.
 */
export async function findCouponCodesForOrders(
  orders: readonly Pick<OrderWithDetail, "id" | "couponCode" | "coupons">[],
): Promise<Map<string, string[]>> {
  if (orders.length === 0) return new Map();
  const onDraftIds = [
    ...new Set(orders.flatMap((order) => order.coupons.map((coupon) => coupon.couponId))),
  ];
  const [claims, onDrafts] = await Promise.all([
    prisma.$queryRaw<{ id: string; orderId: string; code: string }[]>`
      SELECT claim."id", claim."order_id" AS "orderId", coupon."code"
        FROM "coupon_redemptions" AS claim
        JOIN "coupons" AS coupon ON coupon."id" = claim."coupon_id"
       WHERE claim."order_id" IN (${Prisma.join(orders.map((order) => order.id))})
         AND claim."status" <> 'RELEASED'
       ORDER BY claim."held_at", claim."id"`,
    onDraftIds.length === 0
      ? []
      : prisma.coupon.findMany({
          where: { id: { in: onDraftIds } },
          select: { id: true, code: true },
        }),
  ]);
  witnessRawRead("CouponRedemption", claims);
  const codeOf = new Map(onDrafts.map((coupon) => [coupon.id, coupon.code]));
  const claimedBy = new Map<string, string[]>();
  for (const { orderId, code } of claims) {
    claimedBy.set(orderId, [...(claimedBy.get(orderId) ?? []), code]);
  }
  return new Map(
    orders.map((order) => {
      const claimed = claimedBy.get(order.id) ?? [];
      const carried = order.coupons.flatMap((c) => codeOf.get(c.couponId) ?? []);
      // An order older than claims has its first code and nothing else.
      const first = order.couponCode ? [order.couponCode] : [];
      return [order.id, [claimed, carried, first].find((codes) => codes.length > 0) ?? []];
    }),
  );
}

/** What narrows the booked seats of a range of days (#348). */
export interface DeliveryRange {
  from: string;
  to: string;
  methodId?: string | undefined;
}

/**
 * The seats booked from one day to another, by day and hour, with the order that
 * holds each (#348). A released seat is not a delivery. Dates are ISO, so they
 * compare as text.
 */
export async function listDeliveriesInOrganization(
  range: DeliveryRange,
  page: { skip: number; take: number },
  access: OrgReach,
) {
  const where: Prisma.SlotBookingWhereInput = {
    status: "BOOKED",
    slotDate: { gte: range.from, lte: range.to },
    ...(range.methodId ? { slot: { methodId: range.methodId } } : {}),
    order: { is: whereForOrg(access.orgScope, access.organizationId) },
  };
  const [rows, total] = await Promise.all([
    prisma.slotBooking.findMany({
      where,
      orderBy: [
        { slotDate: "asc" },
        { slot: { startTime: "asc" } },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      ...page,
      select: {
        slotDate: true,
        slot: {
          select: {
            id: true,
            label: true,
            startTime: true,
            endTime: true,
            method: { select: { id: true, title: true } },
          },
        },
        order: {
          select: {
            id: true,
            orderNumber: true,
            stateKey: true,
            paymentStatus: true,
            shipTo: true,
          },
        },
      },
    }),
    prisma.slotBooking.count({ where }),
  ]);
  return { rows, total };
}

/**
 * The refund attempts of each of `orderIds` that the gateway has not refused,
 * oldest first, in one query for a page of orders (the customer's refunds).
 *
 * 🔒 Only the columns a customer may read are selected: never the gateway's
 * references, the idempotency key, the refusal, the operator who resolved it
 * or what they wrote. `providerKey` is the way the money went back (the
 * gateway, or how an operator returned it by hand), and `byHand` says which of
 * the two it is; the reference it is told from stays here.
 */
export async function findCustomerRefundAttemptsForOrders(orderIds: readonly string[]): Promise<
  {
    orderId: string;
    outcome: "PENDING" | "SUCCEEDED" | "ERROR";
    amountMinor: number;
    currencyCode: string;
    claimedAt: Date;
    answeredAt: Date | null;
    resolvedAt: Date | null;
    providerKey: string;
    byHand: boolean;
  }[]
> {
  if (orderIds.length === 0) return [];
  const rows = await prisma.orderRefundAttempt.findMany({
    where: { orderId: { in: [...orderIds] }, outcome: { not: "FAILED" } },
    select: {
      orderId: true,
      outcome: true,
      amountMinor: true,
      currencyCode: true,
      claimedAt: true,
      answeredAt: true,
      resolvedAt: true,
      providerKey: true,
      providerRef: true,
    },
    orderBy: [{ claimedAt: "asc" }, { id: "asc" }],
  });
  return rows.flatMap(({ providerRef, ...row }) =>
    row.outcome === "FAILED"
      ? []
      : [
          {
            ...row,
            outcome: row.outcome,
            byHand: providerRef.startsWith(RETURN_BY_HAND_REF),
          },
        ],
  );
}

/**
 * Every refund attempt of one order as an operator may read it, the refused
 * ones too. The payment's own reference and the idempotency key stay here, as
 * on the refund desk: they are what we sent, not what the gateway did.
 * `returnTransactionId` is the payment record of a return by hand.
 */
export async function findOperatorRefundAttempts(orderId: string) {
  const rows = await prisma.orderRefundAttempt.findMany({
    where: { orderId },
    select: {
      id: true,
      orderId: true,
      outcome: true,
      amountMinor: true,
      currencyCode: true,
      claimedAt: true,
      answeredAt: true,
      resolvedAt: true,
      providerKey: true,
      providerRef: true,
      refundRef: true,
      refundRefSource: true,
      failureReason: true,
      resolvedByActorId: true,
    },
    orderBy: [{ claimedAt: "asc" }, { id: "asc" }],
  });
  return rows.map(({ providerRef, ...row }) => {
    const byHand = providerRef.startsWith(RETURN_BY_HAND_REF);
    return {
      ...row,
      byHand,
      returnTransactionId: byHand ? providerRef.slice(RETURN_BY_HAND_REF.length) : null,
    };
  });
}

/**
 * Who recorded each return by hand of an order, by its payment record's id.
 * A return recorded before its event named the record is absent.
 */
export async function findReturnRecorders(orderId: string): Promise<Map<string, string>> {
  const events = await prisma.orderEvent.findMany({
    where: { orderId, type: "payment_returned" },
    select: { metadata: true },
  });
  const recorders = new Map<string, string>();
  for (const { metadata } of events) {
    const { transactionId, adminUserId } = (metadata ?? {}) as Record<string, unknown>;
    if (typeof transactionId === "string" && typeof adminUserId === "string") {
      recorders.set(transactionId, adminUserId);
    }
  }
  return recorders;
}

/** The number of each order of `ids` that exists, by id: what a wallet entry about it is called. */
export async function orderNumbersByIds(
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.order.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, orderNumber: true },
  });
  return new Map(rows.map((row) => [row.id, row.orderNumber]));
}

export function findOrderByNumber(orderNumber: string): Promise<OrderWithDetail | null> {
  return prisma.order.findUnique({ where: { orderNumber }, include: orderInclude });
}
export function findOrderByPaymentIntentId(
  paymentIntentId: string,
): Promise<OrderWithDetail | null> {
  return prisma.order.findUnique({ where: { paymentIntentId }, include: orderInclude });
}
export async function listOrdersForUserPage(
  userId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.OrderWhereInput;
    orderBy?: Prisma.OrderOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), userId };
  const [rows, total] = await prisma.$transaction([
    prisma.order.findMany({
      where,
      orderBy: orderBy ?? { createdAt: "desc" },
      include: orderInclude,
      skip,
      take,
    }),
    prisma.order.count({ where }),
  ]);
  return { rows, total };
}

/** How many of a user's orders each state holds, within `filter`. */
export async function countOrdersForUserByState(
  userId: string,
  filter: Prisma.OrderWhereInput,
): Promise<Map<string, number>> {
  const rows = await prisma.order.groupBy({
    by: ["stateKey"],
    where: { AND: [filter, { userId }] },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.stateKey, row._count._all]));
}

/** The keys of every state of one category; `Order` holds the key and no relation. */
async function stateKeysFor(category: OrderStateCategory): Promise<string[]> {
  const states = await prisma.orderState.findMany({ where: { category }, select: { key: true } });
  return states.map((state) => state.key);
}

/**
 * Admin listing: filtered, sorted and paginated.
 *
 * `filter` and `orderBy` come from the list contract (#544 T544.3), which owns
 * the date ranges and the sort allow-list. The one thing this function must not
 * do is build two predicates: `where` is assembled once and handed to both the
 * rows and the count, so a `total` cannot describe a different set than the
 * page it accompanies.
 */
export async function listOrders(opts: {
  stateKey?: string;
  /** What the order's state is for, whatever its key. */
  category?: OrderStateCategory;
  /** Date-range predicate from the contract. */
  filter?: Prisma.OrderWhereInput;
  orderBy: Prisma.OrderOrderByWithRelationInput[];
  skip: number;
  take: number;
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
}): Promise<{ rows: OrderWithDetail[]; total: number }> {
  const where: Prisma.OrderWhereInput = {
    ...opts.filter,
    ...(opts.stateKey ? { stateKey: opts.stateKey } : {}),
    // Under its own key: beside `status` it narrows that rather than replacing it.
    ...(opts.category ? { NOT: { stateKey: { notIn: await stateKeysFor(opts.category) } } } : {}),
    ...whereForOrg("own_org", opts.organizationId),
  };
  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: opts.orderBy,
      skip: opts.skip,
      take: opts.take,
      include: orderInclude,
    }),
    prisma.order.count({ where }),
  ]);
  return { rows, total };
}

// --- mutations -------------------------------------------------------------

/**
 * An order edit, with its change record (M37 T37.1b).
 *
 * `OrderEvent` records what the WORKFLOW did — the transitions, driven by the
 * state machine. This records what somebody EDITED, which is the half a dispute
 * turns on: "the total used to be 128000" is not a transition and left no trace
 * anywhere before this.
 */
export async function updateOrder(
  id: string,
  data: Prisma.OrderUpdateInput,
): Promise<OrderWithDetail> {
  const after = await prisma.$transaction(async (tx) => {
    const before = await tx.order.findUnique({ where: { id } });
    const updated = await tx.order.update({ where: { id }, data, include: orderInclude });
    await captureChange(tx, "order", { before, after: updated });
    return updated;
  });
  // Every edit to an order's money, its payment date, its refund total or its
  // cancellation comes through here, and any of them can change what a CLOSED
  // period's report says (M43 T43.1c AC4). Cached answers for this
  // organisation's orders are retired.
  await reportsChanged(after.organizationId, "orders");
  return after;
}

/**
 * The prefix a DRAFT order's provisional number carries (M39 T39.1b).
 *
 * Deliberately not a real number: under the `sequence` format `nextOrderNumber`
 * counts the rows already carrying the shop's prefix, so a draft holding one would
 * both consume it and, once abandoned, leave a permanent gap in the sequence.
 */
export const DRAFT_ORDER_NUMBER_PREFIX = "DRAFT-";

/**
 * Gives a finalised draft its real number, in the same form as a storefront
 * order's (M39 T39.1g AC7). Idempotent: an order that already has a
 * real number keeps it, so a retried finalisation cannot renumber an order.
 */
export async function assignOrderNumber(
  orderId: string,
  client?: Prisma.TransactionClient,
  /**
   * What {@link orderNumbering} answered, read BEFORE `client`'s transaction
   * opened (#126). Omitted, it is read here, which is right only when no
   * transaction of the caller's is open.
   */
  known?: OrderNumbering,
): Promise<string> {
  const numbering = known ?? (await orderNumbering());
  const run = async (tx: Prisma.TransactionClient): Promise<string> => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { orderNumber: true },
    });
    if (!order) throw new Error("Order not found for numbering.");
    if (!order.orderNumber.startsWith(DRAFT_ORDER_NUMBER_PREFIX)) return order.orderNumber;
    const orderNumber = await nextOrderNumber(tx, numbering);
    await tx.order.update({ where: { id: orderId }, data: { orderNumber } });
    return orderNumber;
  };
  if (client) return run(client);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await prisma.$transaction(run);
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 4) continue;
      throw error;
    }
  }
  throw new Error("Failed to allocate a unique order number.");
}

/** An order as a new checkout of its basket sees it. */
export interface OrderFromCart {
  id: string;
  orderNumber: string;
  stateKey: string;
  paymentStatus: string;
  userId: string | null;
  guestTokenHash: string | null;
}

/**
 * Every order this basket has made, oldest first, in one read: a new checkout
 * supersedes the unpaid ones of its buyer (#275), and knows by the rest which
 * order another checkout of the basket makes meanwhile (#356). Whose each is
 * comes with it: a basket that changed hands (a merge at sign-in) must never
 * cancel somebody else's order.
 */
export function listOrdersFromCart(cartId: string): Promise<OrderFromCart[]> {
  return prisma.order.findMany({
    where: { cartId },
    select: {
      id: true,
      orderNumber: true,
      stateKey: true,
      paymentStatus: true,
      userId: true,
      guestTokenHash: true,
    },
    orderBy: { createdAt: "asc" },
  });
}

/**
 * Whether another checkout of this basket has placed an order since `known`
 * was read (#356), asked under a lock of the basket's own that is held until
 * `tx` ends. Of two checkouts at one moment the second waits here for the first
 * to commit, and then sees its order: goods refuse the second by their hold,
 * and a basket of files or services has nothing else to refuse it by.
 *
 * The newest such order, with whose it is, or null: the refusal names it to its
 * own buyer (`isBuyersOrder` in `checkout/supersede.ts`).
 */
export async function cartOrderedMeanwhile(
  tx: Prisma.TransactionClient,
  cartId: string,
  known: readonly string[],
): Promise<Pick<Order, "id" | "orderNumber" | "userId" | "guestTokenHash"> | null> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`checkout:${cartId}`}, 0))`;
  return tx.order.findFirst({
    where: { cartId, id: { notIn: [...known] } },
    select: { id: true, orderNumber: true, userId: true, guestTokenHash: true },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * What an event says, kept as a catalogue key and its values, and made into
 * text when it is read, in the reader's language (#312). There is no free
 * `message` here on purpose: a sentence written in English would be English for
 * every reader, and an operator's words go in `note`, which only operators read.
 */
export interface OrderEventInput {
  type: string;
  messageKey: string;
  params?: Prisma.InputJsonObject;
  /** What an operator typed, for colleagues. Never shown to the customer (F-065). */
  note?: string | null;
  metadata?: Prisma.InputJsonValue;
}

export function appendOrderEvent(
  orderId: string,
  input: OrderEventInput,
  client: Prisma.TransactionClient = prisma,
) {
  return client.orderEvent.create({
    data: {
      orderId,
      type: input.type,
      messageKey: input.messageKey,
      ...(input.params !== undefined ? { params: input.params } : {}),
      note: input.note?.trim() || null,
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    },
  });
}

/** Whether an order's timeline already says this about a claim. */
export async function hasOrderEventForClaim(
  orderId: string,
  type: string,
  claimId: string,
): Promise<boolean> {
  const count = await prisma.orderEvent.count({
    where: { orderId, type, metadata: { path: ["claimId"], equals: claimId } },
  });
  return count > 0;
}

// --- order-history helpers (wire the coupon context ports in T6.4) ---------

/**
 * An order that was paid for and still stands: `wasSettled` as a filter, and not
 * cancelled. One that owes again after an edit is `PARTIALLY_PAID` with its
 * `paidAt` (#79) and is as much a purchase as before; a deposit on an order never
 * settled has none. A refunded order says so in its status, and a cancelled one
 * whose cash is still to be returned stays `PAID`, so it is asked by its date.
 */
const SETTLED_AND_STANDING = {
  cancelledAt: null,
  OR: [{ paymentStatus: "PAID" }, { paymentStatus: "PARTIALLY_PAID", paidAt: { not: null } }],
} satisfies Prisma.OrderWhereInput;

export async function hasPaidOrderForUser(userId: string): Promise<boolean> {
  return (await prisma.order.count({ where: { userId, ...SETTLED_AND_STANDING } })) > 0;
}

/**
 * Which of `userIds` placed an order that was paid and stands, with the
 * product's own organisation, holding a line for the product in any of its
 * languages (an order line names the entry in the language it was bought in,
 * and a review is read in another). An unpaid, cancelled or refunded order is
 * not a purchase the shop vouches for.
 */
export async function paidBuyersOfEntry(
  product: { translationGroupId: string; organizationId: string },
  userIds: readonly string[],
): Promise<Set<string>> {
  const rows = await prisma.order.findMany({
    where: {
      ...whereForOrg("own_org", product.organizationId),
      userId: { in: [...userIds] },
      ...SETTLED_AND_STANDING,
      lines: { some: { productEntry: { translationGroupId: product.translationGroupId } } },
    },
    select: { userId: true },
    distinct: ["userId"],
  });
  return new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])));
}
/* The four coupon-redemption counts that used to live here were deleted in
 * W3.10 (#829). They counted PAID orders carrying the code, which is a count
 * that cannot be CLAIMED: there is no row to lock and no constraint that
 * refuses an N+1st order. The caps are counted from `coupon_redemptions` now —
 * see `src/repositories/coupon/redemption.repository.ts`. `hasPaidOrderForUser`
 * above stays, because FIRST_ORDER asks a question about orders and not about a
 * redemption budget. */

export type { OrgReach };

/**
 * A guest's orders become an account's (F-262, F-263): every order placed with
 * this exact address that nobody owns yet. An order that already has an owner is
 * never moved, so a second account proving the same address cannot take what the
 * first one holds. The address is compared as stored (orders keep it lower-cased).
 */
export function claimGuestOrdersByAddress(email: string, userId: string) {
  return prisma.order.updateMany({
    where: { email, userId: null },
    data: { userId },
  });
}

/**
 * One guest order becomes an account's (#68), where nobody owns it yet. False
 * when somebody did in between.
 */
export async function claimGuestOrder(id: string, userId: string): Promise<boolean> {
  const { count } = await prisma.order.updateMany({
    where: { id, userId: null },
    data: { userId },
  });
  return count > 0;
}

/** How many orders each of these customers has in the organisation; one with none is left out. */
export async function countOrdersByCustomer(
  userIds: readonly string[],
  organizationId: string,
): Promise<Map<string, number>> {
  const rows = await prisma.order.groupBy({
    by: ["userId"],
    _count: { _all: true },
    where: { userId: { in: [...userIds] }, ...whereForOrg("own_org", organizationId) },
  });
  return new Map(rows.flatMap((row) => (row.userId ? [[row.userId, row._count._all]] : [])));
}

/**
 * What a customer paid in the organisation, a row per currency, by code: paid
 * and not cancelled. A refund of money held past an order's total was no sale's
 * (#79) and is left out.
 */
export async function settledOrdersOfCustomer(userId: string, organizationId: string) {
  const where = {
    userId,
    paidAt: { not: null },
    cancelledAt: null,
    ...whereForOrg("own_org", organizationId),
  } satisfies Prisma.OrderWhereInput;
  const past = await prisma.orderRefundAttempt.groupBy({
    by: ["currencyCode"],
    _sum: { pastTotalMinor: true },
    where: { outcome: { not: "FAILED" }, pastTotalMinor: { gt: 0 }, order: where },
  });
  const pastTotal = new Map(past.map((row) => [row.currencyCode, row._sum.pastTotalMinor ?? 0]));
  const rows = await prisma.order.groupBy({
    by: ["currency"],
    _count: { _all: true },
    _sum: { totalCents: true, refundedCents: true },
    _max: { paidAt: true },
    where,
    orderBy: { currency: "asc" },
  });
  return rows.map((row) => ({
    currency: row.currency,
    orders: row._count._all,
    totalMinor: row._sum.totalCents ?? 0,
    refundedMinor: (row._sum.refundedCents ?? 0) - (pastTotal.get(row.currency) ?? 0),
    lastPaidAt: row._max.paidAt!.toISOString(),
  }));
}

/** The account the order belongs to acted on it, signed in. The first time is kept. */
export async function markActedOnByOwner(orderId: string, userId: string): Promise<void> {
  await prisma.order.updateMany({
    where: { id: orderId, userId, customerActedAt: null },
    data: { customerActedAt: new Date() },
  });
}
