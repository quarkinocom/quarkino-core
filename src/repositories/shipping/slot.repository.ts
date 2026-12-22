import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { slotRunsOn } from "../../utils/weekday.js";

/**
 * Delivery windows, slots and bookings (M29 T29.22).
 *
 * Capacity is the count of live `SlotBooking` rows for a (slot, date) — never a
 * cached counter, so it cannot drift from reality. Two checkouts racing for the
 * last seat are serialised by a transaction-scoped **advisory lock** on the
 * (slot, date) pair: the loser waits, re-counts against the winner's committed
 * row, sees the slot full and is refused — exactly one succeeds (AC4).
 */

// --- window config ---------------------------------------------------------

export function findWindowConfigForMethod(methodId: string) {
  return prisma.shippingWindowConfig.findUnique({ where: { methodId } });
}

export interface WindowConfigData {
  leadDays?: number;
  maxAdvanceDays?: number;
  closedWeekdays?: number[];
  holidays?: string[];
  cutoffTime?: string | null;
  timezone?: string;
}

/** Creates or replaces the method's window config (admin write). */
/** What a window has where the operator said nothing: the columns' own defaults. */
export const WINDOW_DEFAULTS = { leadDays: 0, maxAdvanceDays: 14 } as const;

export function upsertWindowConfig(methodId: string, data: WindowConfigData) {
  const values = {
    leadDays: data.leadDays ?? WINDOW_DEFAULTS.leadDays,
    maxAdvanceDays: data.maxAdvanceDays ?? WINDOW_DEFAULTS.maxAdvanceDays,
    closedWeekdays: data.closedWeekdays ?? [],
    holidays: data.holidays ?? [],
    cutoffTime: data.cutoffTime ?? null,
    timezone: data.timezone ?? "UTC",
  };
  return prisma.shippingWindowConfig.upsert({
    where: { methodId },
    create: { methodId, ...values },
    update: values,
  });
}

export function deleteWindowConfig(methodId: string) {
  return prisma.shippingWindowConfig.deleteMany({ where: { methodId } });
}

// --- slots -----------------------------------------------------------------

export function listSlotsForMethod(methodId: string, opts: { enabledOnly?: boolean } = {}) {
  return prisma.shippingSlot.findMany({
    where: { methodId, ...(opts.enabledOnly ? { enabled: true } : {}) },
    orderBy: [{ sortOrder: "asc" }, { startTime: "asc" }],
  });
}

/**
 * The paginated read behind `GET /admin/shipping/methods/:methodId/slots`
 * (#531). `listSlotsForMethod` above stays for delivery-window resolution,
 * which needs every enabled slot to pick one — not a list view.
 */
export async function listSlotsForMethodPage(
  methodId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.ShippingSlotWhereInput;
    orderBy?: Prisma.ShippingSlotOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), methodId };
  const [rows, total] = await prisma.$transaction([
    prisma.shippingSlot.findMany({
      where,
      orderBy: orderBy ?? [{ sortOrder: "asc" }, { startTime: "asc" }],
      skip,
      take,
    }),
    prisma.shippingSlot.count({ where }),
  ]);
  return { rows, total };
}

export function findSlotById(id: string) {
  return prisma.shippingSlot.findUnique({ where: { id } });
}

export interface SlotData {
  label?: string | null;
  startTime?: string;
  endTime?: string;
  capacity?: number;
  enabled?: boolean;
  /** ISO weekdays, 1 = Monday ... 7 = Sunday; empty or absent means every day (#145). */
  weekdays?: number[];
  sortOrder?: number;
}

export function createSlot(
  methodId: string,
  data: SlotData & { startTime: string; endTime: string; capacity: number },
) {
  return prisma.shippingSlot.create({
    data: {
      methodId,
      label: data.label ?? null,
      startTime: data.startTime,
      endTime: data.endTime,
      capacity: data.capacity,
      enabled: data.enabled ?? true,
      weekdays: data.weekdays ?? [],
      sortOrder: data.sortOrder ?? 0,
    },
  });
}

export function updateSlot(id: string, data: SlotData) {
  return prisma.shippingSlot.update({
    where: { id },
    data: {
      ...(data.label !== undefined ? { label: data.label } : {}),
      ...(data.startTime !== undefined ? { startTime: data.startTime } : {}),
      ...(data.endTime !== undefined ? { endTime: data.endTime } : {}),
      ...(data.capacity !== undefined ? { capacity: data.capacity } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      ...(data.weekdays !== undefined ? { weekdays: data.weekdays } : {}),
      ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
    },
  });
}

type DeleteOutcome = "deleted" | "booked" | "missing";

/**
 * Deletes a method unless one of its slots has a delivery still to come: its
 * slots and their bookings would go with it (F-147). Locked as a slot's own
 * deletion is.
 */
export function deleteMethodUnlessBooked(id: string, fromDate: string): Promise<DeleteOutcome> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "shipping_slots" WHERE "method_id" = ${id} ORDER BY "id" FOR UPDATE`;
    const waiting = await tx.slotBooking.count({
      where: { slot: { methodId: id }, status: "BOOKED", slotDate: { gte: fromDate } },
    });
    if (waiting > 0) return "booked";
    const { count } = await tx.shippingMethod.deleteMany({ where: { id } });
    return count === 1 ? "deleted" : "missing";
  });
}

/** What a method's deletion takes with it, or is refused for (#93). */
export async function countSlotsAndBookings(
  methodId: string,
  fromDate: string,
): Promise<{ slots: number; upcomingBookings: number }> {
  const [slots, upcomingBookings] = await Promise.all([
    prisma.shippingSlot.count({ where: { methodId } }),
    prisma.slotBooking.count({
      where: { slot: { methodId }, status: "BOOKED", slotDate: { gte: fromDate } },
    }),
  ]);
  return { slots, upcomingBookings };
}

/**
 * Deletes a slot nobody is waiting for (F-147). Its bookings go with it, so it
 * stays while a live one is on `fromDate` or later. The row lock makes a
 * booking under way finish first: it holds the slot by its foreign key.
 */
export function deleteSlotUnlessBooked(id: string, fromDate: string): Promise<DeleteOutcome> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "shipping_slots" WHERE "id" = ${id} FOR UPDATE`;
    const waiting = await tx.slotBooking.count({
      where: { slotId: id, status: "BOOKED", slotDate: { gte: fromDate } },
    });
    if (waiting > 0) return "booked";
    const { count } = await tx.shippingSlot.deleteMany({ where: { id } });
    return count === 1 ? "deleted" : "missing";
  });
}

// --- capacity + booking ----------------------------------------------------

/**
 * Live booking counts for a set of slots across a set of dates, as a map keyed
 * `slotId|date`. Absent keys mean zero — used to compute remaining capacity when
 * surfacing offers, which is a display concern and needs no lock.
 */
export async function countBookedForSlots(
  slotIds: string[],
  dates: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (slotIds.length === 0 || dates.length === 0) return out;
  const groups = await prisma.slotBooking.groupBy({
    by: ["slotId", "slotDate"],
    where: { slotId: { in: slotIds }, slotDate: { in: dates }, status: "BOOKED" },
    _count: { _all: true },
  });
  for (const g of groups) out.set(`${g.slotId}|${g.slotDate}`, g._count._all);
  return out;
}

export interface BookSlotResult {
  ok: boolean;
  reason?: "not_found" | "disabled" | "full" | "not_that_day";
  bookingId?: string;
}

/**
 * Books one seat on (slot, date) for an order, atomically (AC3/AC4). MUST run
 * inside the checkout transaction so a failure rolls the order back with it. The
 * advisory lock serialises concurrent bookings for the same (slot, date); the
 * seat count is then read from committed rows, so the capacity check is exact.
 */
export async function bookSlotAtomic(
  tx: Prisma.TransactionClient,
  input: { slotId: string; slotDate: string; orderId: string },
): Promise<BookSlotResult> {
  // Serialise everyone booking this exact (slot, date). Transaction-scoped, so
  // it releases on commit/rollback — no manual unlock, no leak.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`slot:${input.slotId}:${input.slotDate}`}))`;

  const slot = await tx.shippingSlot.findUnique({ where: { id: input.slotId } });
  if (!slot) return { ok: false, reason: "not_found" };
  if (!slot.enabled) return { ok: false, reason: "disabled" };
  // The band is not offered on that day of the week (#145). Checked here too:
  // the seat is what the checkout and the order desk both come to.
  if (!slotRunsOn(slot, input.slotDate)) return { ok: false, reason: "not_that_day" };

  const booked = await tx.slotBooking.count({
    where: { slotId: input.slotId, slotDate: input.slotDate, status: "BOOKED" },
  });
  if (booked >= slot.capacity) return { ok: false, reason: "full" };

  const booking = await tx.slotBooking.create({
    data: { slotId: input.slotId, slotDate: input.slotDate, orderId: input.orderId },
    select: { id: true },
  });
  return { ok: true, bookingId: booking.id };
}

/**
 * Live seats per date on one slot, from `fromDate` forward (#763).
 *
 * Only `BOOKED` rows count — a `RELEASED` seat is free, which is the whole point
 * of the status — and only dates that have not passed, because an operator can
 * do nothing about a delivery already made.
 */
export async function bookedSeatsByDateFrom(
  slotId: string,
  fromDate: string,
): Promise<{ slotDate: string; booked: number }[]> {
  const groups = await prisma.slotBooking.groupBy({
    by: ["slotDate"],
    where: { slotId, status: "BOOKED", slotDate: { gte: fromDate } },
    _count: { _all: true },
    orderBy: { slotDate: "asc" },
  });
  return groups.map((group) => ({ slotDate: group.slotDate, booked: group._count._all }));
}

/** Releases an order's seat (BOOKED → RELEASED), freeing capacity (AC5). Idempotent. */
export async function releaseBookingForOrder(
  orderId: string,
  client?: Prisma.TransactionClient,
): Promise<boolean> {
  const db = client ?? prisma;
  const { count } = await db.slotBooking.updateMany({
    where: { orderId, status: "BOOKED" },
    data: { status: "RELEASED", releasedAt: new Date() },
  });
  return count > 0;
}

export function findBookingForOrder(orderId: string) {
  return prisma.slotBooking.findUnique({ where: { orderId } });
}
