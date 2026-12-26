import { lookupSerialForAdmin } from "./verification.js";
import type { OrgReach } from "../authz/org-reach.js";
import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { countAndCheck } from "../security/degradable-counter.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * Registering a warranty without becoming a serial oracle (M67 T67.6, D67.5, #252).
 *
 * ## 🔒 The task is the refusal, not the registration
 *
 * `InventoryItem.serial` is unique **per organisation**, and the model records
 * why: *"a GLOBAL unique would turn the 409 into a side channel telling one
 * tenant that another holds a serial (the #533 lesson)."* A public registration
 * endpoint is that side channel, opened deliberately on the front door — and it
 * is worth more to an attacker than the 409 ever was. A valid serial is what a
 * counterfeiter needs to make a fake look real, and an enumerable serial space
 * hands them a list to work from.
 *
 * Two consequences run through everything below.
 *
 * **1. Registration is bound to the purchase.** The serial *and* the order
 * reference — something only the buyer has. A bare serial field with a rate
 * limit on it is the alternative, and a rate limit slows enumeration rather than
 * preventing it: a serial space is guessable, and an attacker who can afford to
 * wait gets the whole list anyway.
 *
 * **2. Every refusal is the SAME refusal.** "No such serial", "that serial is
 * not on that order", "somebody else registered it" and "that order is not
 * paid" all return one message, and the caller cannot tell them apart. Two
 * distinguishable messages are a lookup service with extra steps — and the
 * useful one to an attacker is precisely the distinction between *does not
 * exist* and *exists but is not yours*.
 *
 * ## What the customer never sees
 *
 * `acquiredAt`, `acquisitionCostMinor` and `condition` are provenance, and cost
 * above all: it is the shop's buying price and the single most valuable field on
 * the row (AC 7). The successful response says what was registered and when the
 * cover runs to. Nothing else.
 */

/** How long cover lasts when nobody has said otherwise. */
export const DEFAULT_WARRANTY_MONTHS = 12;
export const WARRANTY_MONTHS_KEY = "warranty_months";

/**
 * How many attempts one serial PREFIX may accumulate.
 *
 * 🔴 Keyed by the prefix rather than by the whole serial, and that is the point
 * (AC 4). The attack is **breadth** — one guess each at ten thousand serials —
 * not depth on one, so a per-serial counter would never reach its limit while
 * the enumeration ran to completion. Serial spaces are structured (a batch
 * letter, a year, a run), so the prefix is what an enumeration holds constant.
 *
 * Fail-CLOSED: this is an authentication-adjacent action in every way that
 * matters — it turns a guess into a confirmed fact about a real product — and
 * `degradable-counter.ts`'s own exception says a bounded local counter on that
 * kind of endpoint is a limit an attacker multiplies by the instance count.
 */
const PREFIX_LENGTH = 4;
const PREFIX_ATTEMPTS = 20;
const PREFIX_WINDOW_SECONDS = 60 * 60;

export interface RegisterWarrantyInput {
  organizationId: string;
  serial: string;
  /** The order it was sold on — the thing only the buyer has. */
  orderReference: string;
  email: string;
  userId?: string | null;
  at?: Date;
}

export interface WarrantyRegistrationView {
  serial: string;
  startsAt: Date;
  endsAt: Date;
  months: number;
}

/**
 * One refusal, for every reason.
 *
 * Thrown from four different places on purpose. The moment one of them carries
 * a different key or a different status, the endpoint answers "does this serial
 * exist?" for anybody who can read a response.
 */
function refuse(): never {
  throw new ValidationError({ serial: "inventory.warranty_not_verified" });
}

const prefixOf = (serial: string): string => serial.trim().toUpperCase().slice(0, PREFIX_LENGTH);

async function warrantyMonths(organizationId: string): Promise<number> {
  const value = await resolveSettingValue(WARRANTY_MONTHS_KEY, {
    id: organizationId,
    isRoot: false,
  });
  const months = typeof value === "number" ? value : Number(value);
  // Declared per organisation, never hard-coded (AC 9) — and a nonsense value
  // falls back to the declared default rather than granting cover that expires
  // on the day it starts.
  return Number.isInteger(months) && months > 0 ? months : DEFAULT_WARRANTY_MONTHS;
}

function addMonths(from: Date, months: number): Date {
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + months);
  return to;
}

export async function registerWarranty(
  input: RegisterWarrantyInput,
): Promise<WarrantyRegistrationView> {
  const serial = input.serial.trim();
  const reference = input.orderReference.trim();
  if (!serial || !reference) refuse();

  // Before anything is looked up. A limiter consulted after the lookup is a
  // limiter that has already answered the question it exists to refuse.
  const budget = await countAndCheck(
    `warranty:prefix:${input.organizationId}:${prefixOf(serial)}`,
    {
      limit: PREFIX_ATTEMPTS,
      windowSeconds: PREFIX_WINDOW_SECONDS,
      expectedInstances: 1,
      failClosed: true,
    },
  );
  if (!budget.allowed) {
    throw new ValidationError({ serial: "inventory.warranty_too_many_attempts" });
  }

  /**
   * 🔒 The serial resolves ONLY within the organisation (AC 8).
   *
   * The per-organisation uniqueness was a deliberate choice, and a lookup that
   * crossed organisations would undo it from the other direction: one tenant
   * could confirm that another holds a serial by registering against it.
   */
  const item = await prisma.inventoryItem.findFirst({
    where: { organizationId: input.organizationId, serial },
    select: { id: true, productUnitId: true },
  });
  if (!item) refuse();

  const order = await prisma.order.findFirst({
    where: {
      organizationId: input.organizationId,
      orderNumber: reference,
      paidAt: { not: null },
      cancelledAt: null,
    },
    select: { id: true, paidAt: true, email: true, userId: true },
  });
  if (!order) refuse();

  // The piece must have been sold on THAT order. Without this the order
  // reference is a password shared by everything in one delivery — and worse,
  // any paid order's number would unlock any serial in the shop.
  const soldOnThisOrder = await prisma.orderLine.findFirst({
    where: { orderId: order.id, inventoryItemId: item.id },
    select: { id: true },
  });
  if (!soldOnThisOrder) refuse();

  // 🔒 And the address must be the one the order was placed with (F-072). The
  // order's email was read and never compared, so a serial and an order number
  // (printed on a box, a receipt, a delivery note) let anybody register the
  // piece under their own address and take its warranty. The same refusal as
  // every other mismatch, so it does not say which half was wrong.
  //
  // The one exception is the order's own account, signed in: the buyer of a
  // gift registers it under the recipient's address (#1039), and their
  // session is a stronger proof than the address would be.
  const placedIt = Boolean(input.userId && order.userId === input.userId);
  if (!placedIt && order.email?.trim().toLowerCase() !== input.email.trim().toLowerCase()) {
    refuse();
  }

  const existing = await prisma.warrantyRegistration.findUnique({
    where: { inventoryItemId: item.id },
    select: { id: true, email: true, startsAt: true, endsAt: true, months: true },
  });
  if (existing) {
    // The same buyer registering twice is idempotent — a second submission of a
    // form is not an attack, and a 409 would send a real customer to support.
    if (existing.email.toLowerCase() === input.email.trim().toLowerCase()) {
      return {
        serial,
        startsAt: existing.startsAt,
        endsAt: existing.endsAt,
        months: existing.months,
      };
    }
    // A DIFFERENT buyer gets the same refusal an unknown serial gets. Telling
    // them "already registered" would confirm the serial exists and was sold.
    refuse();
  }

  const months = await warrantyMonths(input.organizationId);
  // 🔴 From the ORDER, not from now (AC 6). Registering late must not extend
  // cover, or the period is set by whenever somebody got round to the form and
  // two buyers of one batch get different cover for no reason.
  const startsAt = order.paidAt ?? new Date();
  const endsAt = addMonths(startsAt, months);

  let created: { startsAt: Date; endsAt: Date; months: number };
  try {
    created = await prisma.warrantyRegistration.create({
      data: {
        organizationId: input.organizationId,
        inventoryItemId: item.id,
        orderId: order.id,
        userId: input.userId ?? null,
        email: input.email.trim().toLowerCase(),
        startsAt,
        endsAt,
        months,
      },
      select: { startsAt: true, endsAt: true, months: true },
    });
  } catch (error) {
    // Two submissions at the same moment: the second lost at the unique piece.
    // It is read back and answered as the first was, by the same rule as above
    // (F-471): the same buyer is idempotent, anybody else is refused.
    if (!isUniqueViolation(error)) throw error;
    const winner = await prisma.warrantyRegistration.findUnique({
      where: { inventoryItemId: item.id },
      select: { email: true, startsAt: true, endsAt: true, months: true },
    });
    if (!winner || winner.email.toLowerCase() !== input.email.trim().toLowerCase()) refuse();
    created = winner;
  }

  // Deliberately narrow: nothing about acquisition, cost or condition (AC 7).
  return { serial, startsAt: created.startsAt, endsAt: created.endsAt, months: created.months };
}

/** What the shop's staff may read about a registration. Never the customer. */
export function findWarrantyForAdmin(inventoryItemId: string) {
  return prisma.warrantyRegistration.findUnique({
    where: { inventoryItemId },
    select: {
      id: true,
      email: true,
      orderId: true,
      startsAt: true,
      endsAt: true,
      months: true,
      registeredAt: true,
    },
  });
}

/** Exported for the tests that pin the refusal's shape. */
export const WARRANTY_REFUSAL_KEY = "inventory.warranty_not_verified";

/**
 * The admin read, which MAY say "there is none".
 *
 * The public path never distinguishes absence from anything else; this one is
 * behind `inventory.view` and answering a shop's own operator honestly costs
 * nothing, because they can already list the items.
 */
export async function warrantyOrThrow(inventoryItemId: string) {
  const row = await findWarrantyForAdmin(inventoryItemId);
  if (!row) throw new NotFoundError({ messageKey: "inventory.warranty_not_found" });
  return row;
}

/**
 * The warranty registered on one of the operator's own pieces, by its serial
 * (#8: F-215). The piece is found the way the serial lookup finds it, inside
 * the operator's reach, so a registration on another organisation's piece is
 * the same 404 as a serial nobody holds.
 */
export async function warrantyForSerial(serial: string, reach: OrgReach) {
  const item = await lookupSerialForAdmin(serial, reach, { mayReadCost: false });
  return warrantyOrThrow(item.id);
}
