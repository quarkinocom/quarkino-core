import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { HistoryTargetType } from "../history/constants.js";
import { captureChanges } from "../history/capture.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { engagementConfigFor } from "./entry-reaction.service.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";

/**
 * Pinning an entry to the top of its listings (M44 T44.4a).
 *
 * ## The state belongs to the piece, not to the locale row
 *
 * An article pinned in English is pinned in Italian. So every write here
 * applies to the whole translation group in ONE statement — not to the row the
 * operator happened to be looking at, and not row-by-row in a loop, which would
 * leave a half-pinned piece if it failed at the third locale.
 *
 * The columns still live on the row rather than in a group-level table. A
 * separate table would be a second place for the same fact, and the ordering
 * query would have to join to it on every content list in the product.
 *
 * ## A lapsed pin is unpinned before the sweep runs
 *
 * The lapse runs on the content-schedule sweep, beside the scheduled publish
 * and unpublish it is a sibling of. See `pinnedOrderSql` for why it is not
 * enforced in the ordering expression instead.
 */

/** The window a pin may be given, so a typo cannot pin something for a century. */
const MAX_PIN_DAYS = 365 * 5;

export interface PinInput {
  /** Where in the pinned block. Lower is earlier. */
  order?: number;
  /** When the pin lapses. Null (or absent) is a pin with no end. */
  until?: Date | null;
}

export interface PinResult {
  /** How many locale rows the pin was applied to. */
  affected: number;
  pinnedAt: Date | null;
  pinnedOrder: number | null;
  pinnedUntil: Date | null;
}

/**
 * The ORDER BY fragment that puts pins first.
 *
 * `pinned_order ASC NULLS LAST` — an unpinned row has a null order and sorts
 * after every pinned one. It is a plain column expression on purpose, so the
 * `(content_type_id, status, pinned_order, sort_order)` index serves it and so
 * the PANEL can express the identical rule through Prisma's `orderBy`. One rule
 * on both surfaces, agreeing by construction rather than by two
 * implementations happening to match (T44.4b AC2).
 *
 * ## Why the expiry is not in this expression
 *
 * It was, and it was wrong. A `CASE ... pinned_until > NOW()` is exact to the
 * millisecond in SQL and inexpressible in Prisma's `orderBy`, so it would have
 * given the storefront one ordering rule and the panel another — which is the
 * failure AC2 names. The expiry is enforced the way this codebase already
 * enforces "at time T this changes": a sweep on the content-schedule cadence,
 * exactly as `scheduledPublishAt` and `scheduledUnpublishAt` are. A pin can
 * therefore outlive its expiry by up to one sweep, identically on every
 * surface, which is the same guarantee a scheduled unpublish already gives.
 */
export const pinnedOrderSql = Prisma.sql`pinned_order ASC NULLS LAST`;

/** Whether a content type offers pinning at all. */
export async function pinningEnabledFor(contentTypeId: string): Promise<boolean> {
  const type = await findContentTypeById(contentTypeId);
  return type ? engagementConfigFor(type.config).pinning : false;
}

async function loadPinnable(entryId: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  if (!(await pinningEnabledFor(entry.contentTypeId))) {
    throw new BadRequestError({ messageKey: "entry.pinning_not_enabled" });
  }
  return entry;
}

/**
 * Apply a change to every locale row of a piece, and record it once per row.
 *
 * The history capture takes the rows BEFORE and AFTER so a reader can see which
 * locale rows moved, but they share one batch id — the operator performed one
 * act, and a history that reads as three would be describing something that did
 * not happen.
 */
/**
 * Drop what was assembled from each of `entryIds`. A pin is written across a
 * translation group, and a page that lists the entry in another language shows
 * the old order as long as the one that was clicked would have (#1311).
 */
async function bustPinned(entryIds: readonly string[]): Promise<void> {
  for (const id of entryIds) await bustContentPagesForEntry(id);
}

async function writeAcrossGroup(
  translationGroupId: string,
  data: Prisma.EntryUpdateManyMutationInput,
): Promise<string[]> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.entry.findMany({ where: { translationGroupId, deletedAt: null } });
    if (before.length === 0) return [];
    await tx.entry.updateMany({ where: { translationGroupId, deletedAt: null }, data });
    const after = await tx.entry.findMany({ where: { translationGroupId, deletedAt: null } });
    const afterById = new Map(after.map((row) => [row.id, row]));
    await captureChanges(
      tx,
      HistoryTargetType.Entry,
      before.map((row) => ({ before: row, after: afterById.get(row.id) ?? null })),
    );
    return before.map((row) => row.id);
  });
}

/** Pin a piece — every locale of it — with an actor, an order and an optional expiry. */
export async function pinEntry(
  entryId: string,
  actorId: string,
  access: AdminAccess,
  input: PinInput = {},
): Promise<PinResult> {
  const entry = await loadPinnable(entryId, access);

  const order = input.order ?? 0;
  if (!Number.isInteger(order)) {
    throw new BadRequestError({ messageKey: "entry.pin_order_not_integer" });
  }

  const until = input.until ?? null;
  if (until) {
    const now = Date.now();
    if (until.getTime() <= now) {
      // A pin that has already lapsed is not a pin; refusing it is how an
      // operator finds out they typed last year rather than next.
      throw new BadRequestError({ messageKey: "entry.pin_until_in_the_past" });
    }
    if (until.getTime() - now > MAX_PIN_DAYS * 24 * 60 * 60 * 1000) {
      throw new BadRequestError({
        messageKey: "entry.pin_until_too_far",
        params: { days: MAX_PIN_DAYS },
      });
    }
  }

  const pinnedAt = new Date();
  const written = await writeAcrossGroup(entry.translationGroupId, {
    pinnedAt,
    pinnedBy: actorId,
    pinnedOrder: order,
    pinnedUntil: until,
  });
  await bustPinned(written);
  return { affected: written.length, pinnedAt, pinnedOrder: order, pinnedUntil: until };
}

/** Remove the pin from a piece — every locale of it. Idempotent. */
export async function unpinEntry(
  entryId: string,
  _actorId: string,
  access: AdminAccess,
): Promise<PinResult> {
  const entry = await loadPinnable(entryId, access);
  const written = await writeAcrossGroup(entry.translationGroupId, {
    pinnedAt: null,
    pinnedBy: null,
    pinnedOrder: null,
    pinnedUntil: null,
  });
  await bustPinned(written);
  return { affected: written.length, pinnedAt: null, pinnedOrder: null, pinnedUntil: null };
}

/**
 * Clear every pin whose expiry has passed.
 *
 * Idempotent by construction — the `WHERE` no longer matches once the columns
 * are null, so a second run finds nothing (AC6). It runs on the
 * content-schedule sweep, beside the scheduled publish and unpublish it is a
 * sibling of, so a pin falls due on the same cadence every other timed content
 * transition in this codebase does.
 */
export async function lapseExpiredPins(now: Date = new Date()): Promise<number> {
  const lapsed = await prisma.$transaction(async (tx) => {
    const due = await tx.entry.findMany({ where: { pinnedUntil: { not: null, lte: now } } });
    if (due.length === 0) return [];

    await tx.entry.updateMany({
      where: { id: { in: due.map((row) => row.id) } },
      data: { pinnedAt: null, pinnedBy: null, pinnedOrder: null, pinnedUntil: null },
    });
    const after = await tx.entry.findMany({ where: { id: { in: due.map((row) => row.id) } } });
    const afterById = new Map(after.map((row) => [row.id, row]));
    // Recorded rather than exempted, and it is worth saying why: "why is this
    // no longer first" is a question an editor asks, and an answer of "an
    // expiry you set three weeks ago" is only available if the lapse left a
    // row. The volume is bounded by how many pins fall due at once, which is
    // small — this is not the sweep that touches every entry.
    await captureChanges(
      tx,
      HistoryTargetType.Entry,
      due.map((row) => ({ before: row, after: afterById.get(row.id) ?? null })),
    );
    return due.map((row) => row.id);
  });
  // A lapse moves the entry out of the pinned block of every list that shows
  // it, as an unpin does, and owes the same bust (#1311).
  await bustPinned(lapsed);
  return lapsed.length;
}

export interface ReorderPin {
  entryId: string;
  order: number;
}

/**
 * Reorder a whole pinned block in one request (T44.4b AC3).
 *
 * One transaction, one change-history batch, and the ORDER of the statements is
 * the caller's list — so an operator dragging twenty cards gets twenty rows
 * that agree with what they see, rather than twenty requests that can interleave
 * with somebody else's.
 */
export async function reorderPins(
  items: readonly ReorderPin[],
  actorId: string,
): Promise<{ updated: number }> {
  if (items.length === 0) return { updated: 0 };
  for (const item of items) {
    if (!Number.isInteger(item.order)) {
      throw new BadRequestError({ messageKey: "entry.pin_order_not_integer" });
    }
  }

  const entries = await prisma.entry.findMany({
    where: { id: { in: items.map((i) => i.entryId) }, deletedAt: null },
    select: { id: true, translationGroupId: true, contentTypeId: true },
  });
  if (entries.length !== items.length) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const typeIds = [...new Set(entries.map((e) => e.contentTypeId))];
  for (const typeId of typeIds) {
    if (!(await pinningEnabledFor(typeId))) {
      throw new BadRequestError({ messageKey: "entry.pinning_not_enabled" });
    }
  }

  const groupByEntry = new Map(entries.map((e) => [e.id, e.translationGroupId]));
  const written = await prisma.$transaction(async (tx) => {
    const groups = items.map((item) => ({ group: groupByEntry.get(item.entryId)!, ...item }));
    const before = await tx.entry.findMany({
      where: { translationGroupId: { in: groups.map((g) => g.group) }, deletedAt: null },
    });
    for (const item of groups) {
      await tx.entry.updateMany({
        where: { translationGroupId: item.group, deletedAt: null },
        data: { pinnedOrder: item.order, pinnedAt: new Date(), pinnedBy: actorId },
      });
    }
    const after = await tx.entry.findMany({
      where: { translationGroupId: { in: groups.map((g) => g.group) }, deletedAt: null },
    });
    const afterById = new Map(after.map((row) => [row.id, row]));
    // ONE batch for the whole reorder: the operator performed one act.
    await captureChanges(
      tx,
      HistoryTargetType.Entry,
      before.map((row) => ({ before: row, after: afterById.get(row.id) ?? null })),
    );
    return before.map((row) => row.id);
  });
  // The reorder is the same write a pin is, to many entries at once (#1311).
  await bustPinned(written);
  return { updated: written.length };
}
