import { NO_PLACE_NAMES } from "../geo/place-names.js";
import { toOrderDTO } from "../../models/order/order.mappers.js";
import type { OperatorOrderDTO } from "../../models/order/order.types.js";
import {
  findBookedSlotsForOrders,
  findChosenSlots,
  findCouponCodesForOrders,
  listDeliveriesInOrganization,
  type DeliveryRange,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { ValidationError } from "../../utils/app-error.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import type { OrgReach } from "../authz/org-reach.js";
import { wholeName } from "../user/person-reach.js";
import { dueByHandOf, heldByWhom, heldMinorOf, type ChargedOrder } from "./money-by-hand.js";
import type { AddressSnapshot } from "./order-composition.js";
import { DRAFT_STATE_KEY } from "./order-desk.service.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";

/**
 * What an operator's reads say of an order beside its own row (#348): the
 * delivery seat it holds and every code on it. One query each for a page. A draft
 * holds no seat before it is finalised, so its slot is the one chosen (#358).
 */
export async function presentOrdersForOperator(
  orders: readonly OrderWithDetail[],
): Promise<OperatorOrderDTO[]> {
  const [slots, chosen, codes] = await Promise.all([
    findBookedSlotsForOrders(orders.map((order) => order.id)),
    findChosenSlots(orders.filter((order) => order.stateKey === DRAFT_STATE_KEY)),
    findCouponCodesForOrders(orders),
  ]);
  return orders.map((order) => ({
    ...toOrderDTO(order),
    deliverySlot: slots.get(order.id) ?? chosen.get(order.id) ?? null,
    couponCodes: codes.get(order.id) ?? [],
    refundedCents: order.refundedCents,
  }));
}

/**
 * Money on the order that only a person can give back (#9: F-101): what is held,
 * and what of it is due now. An order that ended without the sale (cancelled or
 * refunded) owes all of it, a deposit included. Any other owes what its accepted
 * returns said was due (`refund_due`), less what was given back by hand since, or
 * what it holds past its total once an edit brought that down (#79): whichever is
 * more. What the wallet holds of it, or a gateway that can give it back, is not money by hand.
 */
export async function moneyByHandOf(
  order: Pick<OrderWithDetail, "stateKey" | "events"> & ChargedOrder,
): Promise<{ heldCents: number; dueCents: number }> {
  const [{ byPersonMinor: heldMinor }, workflow] = await Promise.all([
    heldByWhom(order),
    loadOrderWorkflow(),
  ]);
  const category = workflow.stateByKey.get(order.stateKey)?.category;
  if (category === "CANCELLED" || category === "REFUNDED") {
    return { heldCents: heldMinor, dueCents: heldMinor };
  }
  const due = dueByHandOf(order.events);
  const over = (await heldMinorOf(order)) - (order.totalCents - order.walletAppliedCents);
  return { heldCents: heldMinor, dueCents: Math.max(0, Math.min(Math.max(due, over), heldMinor)) };
}

/** The most days one read of the deliveries may span: a quarter. */
export const DELIVERIES_MAX_DAYS = 92;
const DAY_MS = 86_400_000;

/** A day of the calendar as its instant, or null for a date there is none of. */
function dayOf(date: string): number | null {
  const at = new Date(`${date}T00:00:00.000Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date ? null : at.getTime();
}

/**
 * The deliveries of a range of days (#348): what a round is planned from. By the
 * seat and not by the method's calendar, so a day since closed, or a slot since
 * switched off, still shows whoever is waiting.
 */
export async function listDeliveries(range: DeliveryRange & PageRequest, access: OrgReach) {
  const from = dayOf(range.from);
  const to = dayOf(range.to);
  if (from === null || to === null || to < from || to - from >= DELIVERIES_MAX_DAYS * DAY_MS) {
    throw new ValidationError(
      { to: "order.deliveries_range_invalid" },
      { messageKey: "order.deliveries_range_invalid", params: { days: DELIVERIES_MAX_DAYS } },
    );
  }
  const page = resolvePage(range);
  const { rows, total } = await listDeliveriesInOrganization(
    range,
    { skip: page.skip, take: page.take },
    access,
  );
  return {
    deliveries: rows.map(({ slotDate, slot, order }) => ({
      date: slotDate,
      ...deliveredTo(order.shipTo),
      startTime: slot.startTime,
      endTime: slot.endTime,
      slotId: slot.id,
      slotLabel: slot.label,
      methodId: slot.method.id,
      methodTitle: slot.method.title,
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.stateKey,
        paymentStatus: order.paymentStatus,
      },
    })),
    ...pageMeta(total, page),
  };
}

/** Whom and where a round goes to, as the order froze it; all null on one with no address. */
function deliveredTo(shipTo: unknown) {
  const to = (shipTo ?? {}) as Partial<AddressSnapshot>;
  const address = [to.address1, to.address2].filter(Boolean).join(", ");
  return {
    recipient: wholeName(to),
    phone: to.phone || null,
    city: to.city || null,
    address: address || null,
    secondPhone: to.secondPhone || null,
    latitude: to.latitude ?? null,
    longitude: to.longitude ?? null,
    divisionId: to.divisionId ?? null,
    // In the reader's language, where the answer is made (`plugins/place-names.ts`).
    ...NO_PLACE_NAMES,
  };
}

/** One answer to the delivery method's form, as an operator reads it. */
export interface DeliveryAnswer {
  key: string;
  /** The question as it was asked; null on a draft, which keeps only the answers. */
  label: string | null;
  type: string | null;
  value: unknown;
}

/**
 * The answers to the delivery method's form, in one shape (#348). A placed order
 * froze each with its question; a draft keeps what was sent, by the field's key.
 */
export function deliveryAnswersOf(stored: unknown): DeliveryAnswer[] {
  if (Array.isArray(stored)) {
    return (stored as Partial<DeliveryAnswer>[]).map((answer) => ({
      key: String(answer.key ?? ""),
      label: answer.label ?? null,
      type: answer.type ?? null,
      value: answer.value ?? null,
    }));
  }
  if (stored === null || typeof stored !== "object") return [];
  return Object.entries(stored as Record<string, unknown>).map(([key, value]) => ({
    key,
    label: null,
    type: null,
    value,
  }));
}
