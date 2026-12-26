import { civilDayKey } from "../reports/period.js";
import { getReportTimeZone } from "../settings/report-settings.js";
import { prisma } from "../../database/prisma.js";

/**
 * `sale_period` — a unit on sale only inside a date window (M55 T55.8, #250).
 *
 * ## One guard, several callers
 *
 * Adding to a cart, re-resolving a cart that has been sitting open, and placing
 * a reservation are three doors into the same question: may this be bought
 * right now? They are answered by {@link resolveSaleWindow} and by nothing
 * else. Two guards would be two answers, and the one that drifted would be
 * whichever door nobody had a test for.
 *
 * ## Civil days, in the shop's zone
 *
 * Both bounds are `DATE` columns and both are INCLUSIVE, so "on sale until the
 * 31st" is on sale for the whole of the 31st — and the 31st is decided where
 * the shop is, not in UTC. That is the same rule the price series follows
 * (T55.1b AC11), and it is the reason this asks `getReportTimeZone()` rather
 * than comparing two `Date`s: at 23:00 UTC on the 30th it is already the 1st in
 * Auckland, and a season that ended on the 30th has ended there.
 *
 * An equal pair is a valid ONE-DAY sale, which is why the database's constraint
 * is `sale_from <= sale_to` rather than `<`.
 *
 * ## A product outside its window stays published
 *
 * That is the whole feature. It remains listed, readable and indexed; only the
 * buying is refused. Unpublishing was always available and is what this exists
 * to avoid.
 */

/** The two columns the window is made of — as little of a unit as this needs. */
export interface SaleWindowUnit {
  saleFrom: Date | null;
  saleTo: Date | null;
}

/**
 * Why a product cannot be bought right now, or that it can.
 *
 * The two refusals are separate cases carrying separate dates on purpose: "it
 * opens on the 1st of June" and "it closed on the 31st of August" are different
 * things to tell a customer, and a single `available: false` would make them
 * the same sentence. It is also what lets a test assert WHICH rule refused —
 * two rules that refuse the same input for different reasons must be
 * distinguishable (AC2).
 */
export type SaleWindowVerdict =
  | { open: true }
  | { open: false; reason: "not_yet"; on: string }
  | { open: false; reason: "ended"; on: string };

const OPEN: SaleWindowVerdict = { open: true };

/** The unit's own `YYYY-MM-DD` bounds — the columns are `DATE`, so UTC reads them. */
function bounds(unit: SaleWindowUnit): { from: string | null; to: string | null } {
  return {
    from: unit.saleFrom ? unit.saleFrom.toISOString().slice(0, 10) : null,
    to: unit.saleTo ? unit.saleTo.toISOString().slice(0, 10) : null,
  };
}

/**
 * Whether ANY of a product's units is on sale on `today`, and if none is, why.
 *
 * A product with no units at all is on sale: the implicit unit is minted on
 * first use, so "no rows yet" means "nothing has restricted this", never "this
 * is unavailable". Treating it as closed would make a brand-new product
 * unbuyable until something happened to touch its stock.
 *
 * Where several units disagree, ONE open unit opens the product — a cart line
 * is an entry, and a product with a variant still on sale is still on sale. The
 * refusal then reports the nearest useful date: the earliest opening if
 * anything is still to come, and otherwise the last day it was on sale.
 *
 * A chosen VARIANT is asked about on its own, as a list of one (#266): the
 * product being open says nothing about a size whose own dates are over.
 */
export function resolveSaleWindow(
  units: readonly SaleWindowUnit[],
  today: string,
): SaleWindowVerdict {
  if (units.length === 0) return OPEN;
  let opensNext: string | null = null;
  let closedLast: string | null = null;
  for (const unit of units) {
    const { from, to } = bounds(unit);
    if ((from === null || from <= today) && (to === null || to >= today)) return OPEN;
    if (from !== null && from > today) {
      if (opensNext === null || from < opensNext) opensNext = from;
      continue;
    }
    // Everything left is a window that has run out — `to` cannot be null here,
    // because a null `to` with a started `from` is open and returned above.
    if (to !== null && (closedLast === null || to > closedLast)) closedLast = to;
  }
  // "Not yet" outranks "ended" when both are true of different units: something
  // is coming back, and that is the more useful thing to say.
  if (opensNext !== null) return { open: false, reason: "not_yet", on: opensNext };
  return { open: false, reason: "ended", on: closedLast ?? today };
}

/** A verdict as a storefront reads it: `reason` and `on` only where it is closed. */
export function toPublicSaleWindow(verdict: SaleWindowVerdict): {
  open: boolean;
  reason?: "not_yet" | "ended";
  on?: string;
} {
  return verdict.open ? { open: true } : { open: false, reason: verdict.reason, on: verdict.on };
}

/** Today, where the shop is. */
export async function saleWindowToday(at: Date = new Date()): Promise<string> {
  return civilDayKey(at, await getReportTimeZone());
}

/**
 * Every product's window, for a page of entries — one query, never one per row.
 *
 * Keyed by ENTRY id although the columns hang off the translation group,
 * because that is what every caller holds. The cart's line resolution walks a
 * whole basket, and an N+1 here would be a query per line on the busiest read
 * a storefront has.
 */
export async function saleWindowsForEntries(
  entryIds: readonly string[],
  today: string,
): Promise<Map<string, SaleWindowVerdict>> {
  const out = new Map<string, SaleWindowVerdict>();
  if (entryIds.length === 0) return out;
  const entries = await prisma.entry.findMany({
    where: { id: { in: [...new Set(entryIds)] } },
    select: { id: true, translationGroupId: true },
  });
  const groups = [...new Set(entries.map((entry) => entry.translationGroupId))];
  const units = await prisma.productUnit.findMany({
    where: { translationGroupId: { in: groups }, retiredAt: null },
    select: { translationGroupId: true, saleFrom: true, saleTo: true },
  });
  const byGroup = new Map<string, SaleWindowUnit[]>();
  for (const unit of units) {
    const list = byGroup.get(unit.translationGroupId) ?? [];
    list.push(unit);
    byGroup.set(unit.translationGroupId, list);
  }
  for (const entry of entries) {
    out.set(entry.id, resolveSaleWindow(byGroup.get(entry.translationGroupId) ?? [], today));
  }
  return out;
}

/** One product's window. The single-piece doors ask through this. */
export async function saleWindowForEntry(
  entryId: string,
  at: Date = new Date(),
): Promise<SaleWindowVerdict> {
  const today = await saleWindowToday(at);
  const windows = await saleWindowsForEntries([entryId], today);
  return windows.get(entryId) ?? OPEN;
}
