import { prisma } from "../../database/prisma.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { resolveAdminActors, type ActorRef } from "../actor/actor.js";
import { parseMentions, resolveMentions } from "../remarks/mentions.js";
import { holdsReportPermission } from "./permission.js";
import { requireReport, resolveScope } from "./report.service.js";
import { REPORT_CALENDARS, civilDate, type Granularity } from "./period.js";
import type { ReportActor, ReportDefinition } from "./types.js";

/**
 * Annotations against a report PERIOD (M59 T59.4, #402).
 *
 * ## Why there is no new model
 *
 * M37's `Remark` already implements a note against a thing: a required author
 * ("an unattributed internal note is gossip, and the point of writing it down
 * is that somebody stands behind it"), pinning, threading with a denormalised
 * root, and an index that serves pinned-first-then-newest as the read rather
 * than as a sort after it. A `ReportAnnotation` table would look cleaner for a
 * day and then need all four of those, none of them tested.
 *
 * So this is a `targetType`, not a feature (D59.5).
 *
 * ## Why the annotation is against a PERIOD and not a RUN
 *
 * This is the decision the whole task turns on. A run is an artefact of when
 * somebody happened to look: the same question asked twice is two runs, a cache
 * flush throws them away, and a definition change makes them incomparable. An
 * annotation keyed to one would pass every test written on the day and lose
 * every note the first time the cache was invalidated.
 *
 * A period is a fact about the world — March 2026 is March 2026 whatever the
 * report does afterwards. "This spike was the press feature" is worth writing
 * down precisely because somebody reads it a year later, and a year later the
 * run it was attached to is long gone.
 *
 * ## Why the generic remark endpoints do NOT serve these
 *
 * `REMARKABLE` maps a target type to a coarse `Capability`, and a report's gate
 * is not coarse: it is `orders.report` or `users.report` or `inventory.report`,
 * per report, from M33's catalog. `report_period` is deliberately absent from
 * that map, so `/admin/remarks` answers `remark.target_not_supported` for one —
 * which is the fail-closed direction. The gate lives here, where the report key
 * is in hand and the right question can be asked.
 */

/** The `Remark.targetType` every report annotation carries. */
export const REPORT_PERIOD_TARGET = "report_period";

const SEPARATOR = "|";

/**
 * Whose period this is.
 *
 * `Remark` is a `global_()` table — "every read reaches it THROUGH the target,
 * whose own scoped read decides whether the caller may be there at all" — and
 * for `report_period` the target is a period OF A REPORT, whose figures are
 * organisation-scoped. Two tenants both reading `commerce.best_sellers` for
 * March 2026 are reading two different numbers, so an annotation against one
 * must not appear under the other. Without this segment the key would be
 * identical for both and the note would cross.
 *
 * The value is the same distinction `scopeCacheKey` already draws one file
 * over: `all_orgs` is its own value rather than absent, because a
 * cross-organisation total is a different number from the acting
 * organisation's and the two must never collide.
 *
 * It stops at the organisation deliberately. An `:own` operator's slice of a
 * period is a VIEW of that period, not a different period, and splitting the
 * key per actor would fragment the institutional memory this task exists to
 * build — everyone would write notes only they could find.
 */
export function reportPeriodScope(def: ReportDefinition, actor: ReportActor): string {
  const scope = resolveScope(def, actor);
  if (!scope) return "-";
  return scope.orgScope === "all_orgs" ? "*" : actor.organizationId;
}

/**
 * The period key, composed in EXACTLY ONE PLACE (AC 7).
 *
 * Two places that compose it will eventually disagree — a granularity spelled
 * differently, a boundary computed inclusively on one side — and the failure is
 * the quiet kind: the note is written successfully, against a period nobody
 * reads. Nothing would report it, because writing succeeded.
 *
 * `reportKey|organizationScope|granularity|periodStart|periodEnd`, with both
 * bounds as inclusive Gregorian ISO days. The ISO day is chosen over anything
 * shorter because ISO days sort lexicographically, which is what lets the
 * intersecting read below bound one side of its scan in the database rather
 * than in memory — and the scope segment sits before the bounds so that the
 * prefix pinning report, tenant and granularity is a literal string.
 */
export function reportPeriodKey(input: {
  reportKey: string;
  organizationScope: string;
  granularity: Granularity;
  periodStart: string;
  periodEnd: string;
}): string {
  return [
    input.reportKey,
    input.organizationScope,
    input.granularity,
    input.periodStart,
    input.periodEnd,
  ].join(SEPARATOR);
}

/** The composed key read back, or null when it is not one of ours. */
export function parseReportPeriodKey(targetId: string): {
  reportKey: string;
  organizationScope: string;
  granularity: string;
  periodStart: string;
  periodEnd: string;
} | null {
  const parts = targetId.split(SEPARATOR);
  if (parts.length !== 5) return null;
  const [reportKey, organizationScope, granularity, periodStart, periodEnd] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  return { reportKey, organizationScope, granularity, periodStart, periodEnd };
}

/**
 * The longest a period of each granularity can be, in days.
 *
 * Used to bound the intersecting scan's lower edge in the DATABASE. A period
 * that intersects a window cannot START earlier than the window's first day
 * minus its own maximum length, so the scan is a range rather than every
 * annotation this report has ever carried — which is the difference between a
 * read that stays constant and one that grows with the age of the shop.
 */
const MAX_PERIOD_DAYS: Record<Granularity, number> = {
  day: 1,
  month: 31,
  quarter: 92,
  year: 366,
};

const MS_PER_DAY = 86_400_000;

function shiftDay(day: string, byDays: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) + byDays * MS_PER_DAY)
    .toISOString()
    .slice(0, 10);
}

export interface ReportAnnotation {
  id: string;
  reportKey: string;
  granularity: string;
  periodStart: string;
  periodEnd: string;
  authorId: string;
  author: ActorRef | null;
  body: string;
  isPinned: boolean;
  threadRootId: string | null;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Handles this write named that nobody was told about.
   *
   * Always every resolvable handle, and that is correct rather than a gap:
   * `resolveMentions` asks whether the mentioned operator may read the TARGET,
   * and it asks `assertTargetReadable`, which does not know `report_period`. So
   * a mention in an annotation notifies nobody — and the author is told so,
   * rather than believing a colleague was called. Notifying them properly means
   * asking whether they may run the report, which is a second implementation of
   * this module's gate; it is worth doing deliberately or not at all.
   */
  mentionsNotDelivered?: string[];
}

interface RemarkRow {
  id: string;
  targetType: string;
  targetId: string;
  authorId: string;
  body: string;
  isPinned: boolean;
  threadRootId: string | null;
  parentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toAnnotation(row: RemarkRow, actors: ReadonlyMap<string, ActorRef>): ReportAnnotation {
  const parsed = parseReportPeriodKey(row.targetId);
  return {
    id: row.id,
    reportKey: parsed?.reportKey ?? "",
    granularity: parsed?.granularity ?? "",
    periodStart: parsed?.periodStart ?? "",
    periodEnd: parsed?.periodEnd ?? "",
    authorId: row.authorId,
    // `Remark.authorId` is required by the model and honoured here rather than
    // defaulted: an unattributed note is gossip, and the schema already says so.
    author: actors.get(row.authorId) ?? null,
    body: row.body,
    isPinned: row.isPinned,
    threadRootId: row.threadRootId,
    parentId: row.parentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * 🔒 The gate, and the whole of it (AC 5).
 *
 * A caller who cannot run the report can neither read nor write its
 * annotations. An annotation says what a number meant — "the spike was the
 * press feature", "this month is short because the warehouse moved" — which is
 * a statement about the figure and is not less sensitive than the figure.
 */
function assertMayAnnotate(
  reportKey: string,
  actor: ReportActor,
): { def: ReportDefinition; organizationScope: string } {
  const def = requireReport(reportKey);
  if (!holdsReportPermission(actor.grants, def.permission)) {
    // 🔴 The catalogue's own 404, byte-identical to the one an unknown report
    // key gets (#998). `listReports` publishes only what the caller's grants
    // cover; an annotation route that answered "that report exists, but no"
    // would recover the withheld set one key at a time, and it is reachable
    // with a GET, which makes it the cheapest probe of the three.
    throw new NotFoundError({ messageKey: "report.unknown_report", params: { key: def.key } });
  }
  // Resolves the tenant segment of the key, and refuses a caller whose grants
  // give no scope at all — the same refusal a run gives, from the same call.
  return { def, organizationScope: reportPeriodScope(def, actor) };
}

export interface ListAnnotationsInput {
  reportKey: string;
  granularity: Granularity;
  /** The window being read, inclusive Gregorian ISO days. */
  fromDay: string;
  toDay: string;
}

/**
 * Every annotation whose period intersects the window, in ONE query (AC 3).
 *
 * One query rather than one per period, which is the difference between a
 * report read that costs a constant and one that costs a round trip per bucket
 * of the window — and a year of days is 365 of them.
 *
 * The intersection is `periodStart <= windowEnd AND periodEnd >= windowFrom`.
 * Both sides of the scan are bounded in the database: the prefix pins the
 * report and the granularity, the upper bound pins `periodStart <= toDay`
 * directly, and the lower bound uses the granularity's own maximum length,
 * because a period that reaches into this window cannot have started earlier
 * than that. The exact end-side test is then applied in memory over a set whose
 * size is a property of the window rather than of the shop's age.
 */
export async function listReportAnnotations(
  input: ListAnnotationsInput,
  actor: ReportActor,
): Promise<{ annotations: ReportAnnotation[] }> {
  const { organizationScope } = assertMayAnnotate(input.reportKey, actor);
  const prefix = [input.reportKey, organizationScope, input.granularity, ""].join(SEPARATOR);
  const earliestStart = shiftDay(input.fromDay, -MAX_PERIOD_DAYS[input.granularity]);

  const rows = await prisma.remark.findMany({
    where: {
      targetType: REPORT_PERIOD_TARGET,
      targetId: {
        gte: `${prefix}${earliestStart}`,
        // `￿` sorts after every character a key can contain, so this is
        // "every key whose period starts on or before `toDay`" without needing
        // the day after it.
        lte: `${prefix}${input.toDay}￿`,
      },
    },
    // Pinned first regardless of age, then newest — `Remark`'s own ordering and
    // its own index, not a second one (AC 6).
    orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }],
  });

  const intersecting = rows.filter((row) => {
    const parsed = parseReportPeriodKey(row.targetId);
    if (!parsed || parsed.reportKey !== input.reportKey) return false;
    if (parsed.organizationScope !== organizationScope) return false;
    if (parsed.granularity !== input.granularity) return false;
    return parsed.periodStart <= input.toDay && parsed.periodEnd >= input.fromDay;
  });

  const actors = await resolveAdminActors(intersecting.map((row) => row.authorId));
  return { annotations: intersecting.map((row) => toAnnotation(row, actors)) };
}

export interface CreateAnnotationInput extends ListAnnotationsInput {
  periodStart: string;
  periodEnd: string;
  body: string;
  parentId?: string;
  isPinned?: boolean;
}

/** The Gregorian day a `YYYY-MM-DD` names, or null when there is no such day. */
function realDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(year, month - 1, day, 12));
  const exact =
    at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
  return exact ? at : null;
}

/**
 * The period a note is written on must be one the report can have: two real
 * days, the end not before the start, and the start the FIRST day of a period
 * of the chosen grouping in the report's own calendar (F-570). A note that
 * fails any of these is stored under a key no window ever reads.
 */
async function assertPeriod(input: {
  granularity: Granularity;
  periodStart: string;
  periodEnd: string;
}): Promise<void> {
  const start = realDay(input.periodStart);
  const end = realDay(input.periodEnd);
  const invalid: Record<string, string> = {};
  if (!start) invalid.periodStart = "report.annotation_period_invalid";
  if (!end) invalid.periodEnd = "report.annotation_period_invalid";
  if (Object.keys(invalid).length > 0) throw new ValidationError(invalid);
  if (end! < start!) {
    throw new ValidationError({ periodEnd: "report.annotation_period_reversed" });
  }
  // The days are Gregorian labels; what month a day is in follows the calendar
  // the report is grouped in, and a run may pick either one per request, so a
  // start that opens a period in ANY of them is a start (a Persian month begins
  // on a Gregorian 21st). Noon UTC read in UTC is the day the label names.
  const aligned = REPORT_CALENDARS.some((calendar) => {
    const { month, day } = civilDate(start!, { timeZone: "UTC", calendar });
    const firstOfPeriod: Record<Granularity, boolean> = {
      day: true,
      month: day === 1,
      quarter: day === 1 && (month - 1) % 3 === 0,
      year: day === 1 && month === 1,
    };
    return firstOfPeriod[input.granularity];
  });
  if (!aligned) {
    throw new ValidationError({ periodStart: "report.annotation_period_misaligned" });
  }
}

export async function createReportAnnotation(
  input: Omit<CreateAnnotationInput, "fromDay" | "toDay">,
  actor: ReportActor,
): Promise<ReportAnnotation> {
  const { def, organizationScope } = assertMayAnnotate(input.reportKey, actor);
  if (!def.granularities.includes(input.granularity)) {
    throw new NotFoundError({
      messageKey: "report_schedule.unsupported_granularity",
      params: { granularity: input.granularity },
    });
  }
  await assertPeriod(input);
  const targetId = reportPeriodKey({
    reportKey: input.reportKey,
    organizationScope,
    granularity: input.granularity,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
  });

  // The thread root, denormalised onto the new row — `Remark`'s own rule, so a
  // reply to a reply still carries the FIRST annotation's id and a thread stays
  // one query (AC 6).
  let threadRootId: string | null = null;
  if (input.parentId) {
    const parent = await prisma.remark.findFirst({
      where: { id: input.parentId, targetType: REPORT_PERIOD_TARGET, targetId },
      select: { id: true, threadRootId: true },
    });
    if (!parent) throw new NotFoundError({ messageKey: "remark.parent_not_found" });
    threadRootId = parent.threadRootId ?? parent.id;
  }

  const row = await prisma.remark.create({
    data: {
      targetType: REPORT_PERIOD_TARGET,
      targetId,
      authorId: actor.id,
      body: input.body,
      isPinned: input.isPinned ?? false,
      parentId: input.parentId ?? null,
      threadRootId,
    },
  });

  const outcome = await resolveMentions(
    parseMentions(input.body),
    { targetType: REPORT_PERIOD_TARGET, targetId },
    actor.id,
  );
  const actors = await resolveAdminActors([row.authorId]);
  return { ...toAnnotation(row, actors), mentionsNotDelivered: outcome.undelivered };
}

/** One annotation this caller may act on, or a 404 that admits nothing. */
async function loadOwn(id: string, actor: ReportActor): Promise<RemarkRow> {
  const row = await prisma.remark.findUnique({ where: { id } });
  if (!row || row.targetType !== REPORT_PERIOD_TARGET) {
    throw new NotFoundError({ messageKey: "remark.not_found" });
  }
  const parsed = parseReportPeriodKey(row.targetId);
  if (!parsed) throw new NotFoundError({ messageKey: "remark.not_found" });
  const { organizationScope } = assertMayAnnotate(parsed.reportKey, actor);
  // Another tenant's annotation is 404, not 403: the same answer a made-up id
  // gives, so the id space says nothing about which periods other
  // organisations have written against.
  if (parsed.organizationScope !== organizationScope) {
    throw new NotFoundError({ messageKey: "remark.not_found" });
  }
  return row;
}

export async function updateReportAnnotation(
  id: string,
  actor: ReportActor,
  input: { body?: string; isPinned?: boolean },
): Promise<ReportAnnotation> {
  const existing = await loadOwn(id, actor);
  // `Remark`'s own rule, unchanged: an annotation is edited by the person who
  // stands behind it, and by nobody else.
  if (existing.authorId !== actor.id) {
    throw new ForbiddenError({ messageKey: "remark.not_yours" });
  }
  const row = await prisma.remark.update({
    where: { id },
    data: {
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
    },
  });
  const actors = await resolveAdminActors([row.authorId]);
  return toAnnotation(row, actors);
}

export async function deleteReportAnnotation(id: string, actor: ReportActor): Promise<void> {
  const existing = await loadOwn(id, actor);
  if (existing.authorId !== actor.id) {
    throw new ForbiddenError({ messageKey: "remark.not_yours" });
  }
  // The note and every answer under it, at any depth, in ONE transaction:
  // `parentId` is a plain column, so deleting the note alone left answers whose
  // parent was gone (F-572). Walked level by level from the note, within its
  // own period key, so no other note is reached.
  const answersDeleted = await prisma.$transaction(async (tx) => {
    const doomed: string[] = [id];
    let frontier = [id];
    while (frontier.length > 0) {
      const children = await tx.remark.findMany({
        where: {
          targetType: REPORT_PERIOD_TARGET,
          targetId: existing.targetId,
          parentId: { in: frontier },
        },
        select: { id: true },
      });
      frontier = children.map((child) => child.id).filter((child) => !doomed.includes(child));
      doomed.push(...frontier);
    }
    await tx.remark.deleteMany({ where: { id: { in: doomed } } });
    return doomed.length - 1;
  });
  await recordAudit({
    actorId: actor.id,
    organizationId: actor.organizationId,
    action: AuditAction.ReportAnnotationDelete,
    targetType: AuditTargetType.Remark,
    targetId: id,
    metadata: { answersDeleted },
  });
}
