import { Prisma } from "../../generated/prisma/client.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { scopedQuery, type ScopedQuery } from "../authz/scope.js";
import { holdsReportPermission } from "./permission.js";
import { resolvedReportPeriodOptions } from "../settings/report-settings.js";
import { validateFilters } from "./filters.js";
import {
  DEFAULT_REPORT_CALENDAR,
  civilDayKey,
  civilToIsoDay,
  toGregorianCivil,
  windowBounds,
  type Granularity,
  type PeriodOptions,
} from "./period.js";
import {
  cacheTtlFor,
  getCachedReport,
  isClosedPeriod,
  reportCacheKey,
  setCachedReport,
} from "./report-cache.js";
import { getReport } from "./registry.js";
import type {
  ReportActor,
  ReportDefinition,
  ReportScopeInput,
  ReportResult,
  ReportRow,
  ReportWindow,
} from "./types.js";

/**
 * Running a report (M43 T43.1b/T43.1c/T43.1e).
 *
 * One path for every report, present and future: resolve the definition,
 * refuse it if the caller may not run it, validate the declared filters,
 * resolve the window in the shop's zone and calendar, narrow it to what the
 * caller may see, and answer from cache when the answer cannot have changed.
 *
 * Nothing in here knows what any particular report counts. That is the
 * milestone's structural promise, and `report-engine.test.ts` holds it to its
 * word by registering a report that exists only inside the test and running it
 * through this function end to end.
 */

/** What a caller asked for, before any of it has been validated. */
export interface RunReportInput {
  key: string;
  from?: string;
  to?: string;
  granularity?: Granularity;
  filters?: Record<string, unknown>;
  /** Bypass the cache and repopulate it, as the dashboard's hard refresh does. */
  refresh?: "soft" | "hard";
  calendar?: PeriodOptions["calendar"];
  /**
   * The calendar `from`/`to` are WRITTEN in (T62.3, #405) — a Persian panel
   * sends the days its operator typed, unconverted. Absent, they are Gregorian
   * ISO days exactly as before. Deliberately a separate parameter from
   * `calendar` (which chooses the buckets), and deliberately never defaulted
   * from the instance setting: the meaning of a request string may not depend
   * on ambient state, or a bookmarked URL would name a different window after
   * an operator changes the setting.
   */
  windowCalendar?: PeriodOptions["calendar"];
}

/** How old the answer is, and where it came from. */
export interface ReportCacheMeta {
  cached: boolean;
  cachedAt: string;
  ageSeconds: number;
  /** True when the window had closed — the answer cannot change on its own. */
  periodClosed: boolean;
  /** The lifetime this entry was stored with, in seconds. */
  ttlSeconds: number;
}

export interface RunReportOutput {
  key: string;
  label: string;
  window: { from: string; to: string };
  granularity: Granularity;
  timeZone: string;
  calendar: PeriodOptions["calendar"];
  filters: Record<string, unknown>;
  columns: ReportDefinition["columns"];
  rows: ReportRow[];
  series: NonNullable<ReportResult["series"]>;
  totalsByCurrency?: NonNullable<ReportResult["totalsByCurrency"]>;
  meta: NonNullable<ReportResult["meta"]>;
  cache: ReportCacheMeta;
  /** The number of rows the report produced, before paging. */
  rowCount: number;
}

const MS_PER_DAY = 86_400_000;

/** The report, or a keyed 404 — never an empty result for a key that is wrong. */
export function requireReport(key: string): ReportDefinition {
  const def = getReport(key);
  if (!def) throw new NotFoundError({ messageKey: "report.unknown_report", params: { key } });
  return def;
}

/**
 * May this actor run it?
 *
 * Refused with the SAME 404 an unknown report key gets (#998). Not an empty
 * result — conflating "forbidden" with "no rows" teaches a client that a report
 * is empty when it is withheld, and that was always wrong.
 *
 * 🔴 This comment used to argue the other way: "the list endpoint hides what the
 * caller may not run; the run endpoint says no". The first half is the problem
 * with the second. `listReports` publishes only the definitions the caller's
 * grants cover, so the set of keys they may NOT run is withheld there — and a
 * 403 here recovers that set one guess at a time, which is the oracle the
 * hiding existed to prevent. A surface that hides its catalogue has to hide it
 * everywhere or not at all.
 *
 * The precise reason stays in the log. `password-login.ts` draws this line
 * first and states it: the attempt log is precise, and the answer is not.
 */
export function assertMayRun(def: ReportDefinition, actor: ReportActor): void {
  if (!holdsReportPermission(actor.grants, def.permission)) {
    // 🔴 `params: { key }` as well as the same key and the same status. The
    // message interpolates the key — "There is no report called “x”" — so a
    // refusal thrown without it would answer with a DIFFERENT body, and the two
    // refusals would be distinguishable by their text after being made
    // indistinguishable by their code. Byte-identical or it is not hidden.
    throw new NotFoundError({ messageKey: "report.unknown_report", params: { key: def.key } });
  }
}

/** Whether the caller additionally sees the report's identifying columns. */
export function seesPersonalColumns(def: ReportDefinition, actor: ReportActor): boolean {
  if (!def.personalColumnPermission) return false;
  return holdsReportPermission(actor.grants, def.personalColumnPermission);
}

/**
 * The window, defaulted to the definition's own range and bounded in the
 * shop's zone (#534) — `from` at local 00:00:00.000, `to` at local
 * 23:59:59.999. With no `to`, the window ends on TODAY IN THAT ZONE, not on
 * the UTC day (F-568). Both halves matter: a window bounded in UTC while the buckets
 * are local days loses its own first hour.
 *
 * A supplied day is read in `input.windowCalendar` (T62.3) and CANONICALISED
 * to the Gregorian day it names before anything downstream sees it — so the
 * window in the output, the stored export request and the cache key have one
 * spelling, and `from=1405-01-01&windowCalendar=persian` hits the same cache
 * entry as `from=2026-03-21`. Equal figures for equal windows is not a
 * property the engine maintains; it is one it cannot lose.
 */
export function resolveWindow(
  def: ReportDefinition,
  input: RunReportInput,
  timeZone: string,
  now: Date,
): ReportWindow {
  const toDay =
    suppliedDay(input.to, "to", input.windowCalendar, timeZone) ?? civilDayKey(now, timeZone);
  const fromDay =
    suppliedDay(input.from, "from", input.windowCalendar, timeZone) ??
    isoDay(new Date(dayStartUtc(toDay) - (def.defaultRangeDays - 1) * MS_PER_DAY));
  // Both ends are Gregorian ISO days by now, so a string compare is the
  // chronological one. A reversed window used to be an empty 200 that looked
  // like a quiet period (#134).
  if (fromDay > toDay) {
    throw new ValidationError(
      { from: "report.window_reversed" },
      { messageKey: "report.window_reversed", params: { from: fromDay, to: toDay } },
    );
  }
  const { from, to } = windowBounds(fromDay, toDay, timeZone);
  return { fromDay, toDay, from, to };
}

/**
 * One supplied window boundary → the Gregorian ISO day it names, or a 400
 * naming the parameter and the calendar it was read in.
 *
 * The Gregorian branch goes through the SAME converter on purpose: the run
 * schema's `format: "date"` became a shape-only pattern so that Persian month
 * lengths fit, which moved "30 February does not exist" from ajv to here. One
 * rule, both calendars, and a nonexistent day is refused rather than rolled
 * into its neighbour.
 */
function suppliedDay(
  raw: string | undefined,
  param: "from" | "to",
  windowCalendar: PeriodOptions["calendar"] | undefined,
  timeZone: string,
): string | undefined {
  if (!raw) return undefined;
  const calendar = windowCalendar ?? DEFAULT_REPORT_CALENDAR;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const gregorian = match
    ? toGregorianCivil(
        { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) },
        { timeZone, calendar },
      )
    : null;
  if (!gregorian) {
    throw new BadRequestError({
      messageKey: "report.window_date_invalid",
      params: { param, calendar },
    });
  }
  return civilToIsoDay(gregorian);
}

function isoDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function dayStartUtc(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/**
 * Narrow the report to what this caller may see — through the SAME
 * `scopedQuery` the list endpoints use (T43.1e AC4).
 *
 * An aggregate hides a scope leak better than a list does: a total is one
 * number and looks correct whatever it summed. So the narrowing is not
 * re-implemented here in a form a report author could forget to apply; it is
 * resolved once, handed to the run as a pair of fragments, and put in the
 * cache key.
 *
 * Returns null for a definition that is explicitly `unscoped`.
 */
export function resolveScope(def: ReportDefinition, actor: ReportActor): ScopedQuery | null {
  if (def.scope.kind === "unscoped") return null;
  const owner = def.scope.owner;
  const scope = scopedQuery(
    actor.grants,
    def.scope.permission,
    // A model with no operator-owner column still goes through the shared
    // helper — the organisation narrowing and the `:all_orgs` widening are the
    // same code either way. The placeholder field is never reached, because an
    // `:own` grant on such a report is refused below rather than applied to a
    // column that does not mean what it would need to.
    owner?.field ?? "id",
    owner?.column ?? Prisma.raw('"id"'),
    actor.id,
    actor.organizationId,
  );
  if (!scope.allowed) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  if (!owner && scope.scope === "own") {
    // Refused, not widened. Narrowing an order aggregate by `user_id` would
    // count the operator's own PURCHASES; treating the grant as `all` would
    // hand a deliberately-narrowed operator the whole shop's totals. Neither is
    // an answer, so the caller is told no.
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  return scope;
}

/**
 * The narrowing as the shared helper's own inputs, for a repository read.
 *
 * An `unscoped` report still narrows by nothing at all — `all_orgs` is what
 * "every organisation" is spelled as everywhere else, so the repository takes
 * one shape whether or not a scope was resolved.
 */
export function scopeInputFor(scope: ScopedQuery | null, organizationId: string): ReportScopeInput {
  return {
    organizationId,
    orgScope: scope?.orgScope ?? "all_orgs",
    recordWhere: scope ? scope.where : {},
  };
}

/**
 * The scope as a plain `where` fragment.
 *
 * `ScopedQuery.where` is typed `Prisma.EntryWhereInput` because record scope
 * was built for entries. The fragment it actually carries only ever holds
 * `organizationId` and the declared owner field, both of which exist on the
 * models reports aggregate — so this widening is a type accommodation, not a
 * behavioural one.
 */
export function scopeWhereFor(scope: ScopedQuery | null): Record<string, unknown> {
  return scope ? scope.where : {};
}

/**
 * The part of the cache key that says whose answer this is.
 *
 * An `:own` caller's entry carries their id; an `all` caller's does not, so
 * every unscoped-within-the-organisation operator shares one entry as they
 * should. `all_orgs` is its own value rather than absent, because a
 * cross-organisation total is a different number from the acting
 * organisation's and the two must never collide.
 */
export function scopeCacheKey(scope: ScopedQuery | null, actorId: string): string {
  if (!scope) return "unscoped";
  const record = scope.scope === "own" ? `own:${actorId}` : "all";
  return `${record}/${scope.orgScope}`;
}

/** Drop the identifying columns a caller may not see, keeping the aggregate. */
function stripPersonalColumns(def: ReportDefinition, rows: ReportRow[]): ReportRow[] {
  const personal = def.columns.filter((c) => c.personal).map((c) => c.key);
  if (personal.length === 0) return rows;
  return rows.map((row) => {
    const out: ReportRow = { ...row };
    for (const key of personal) delete out[key];
    return out;
  });
}

/** The columns a caller is served — the declared set, less what they may not see. */
export function visibleColumns(
  def: ReportDefinition,
  personalColumns: boolean,
): ReportDefinition["columns"] {
  return personalColumns ? def.columns : def.columns.filter((c) => !c.personal);
}

/**
 * Run one report, from cache when the answer cannot have changed.
 *
 * `refresh: "hard"` bypasses the read and repopulates, exactly as the
 * dashboard's hard refresh does — an operator who suspects a stale figure has
 * a way to ask again without an administrator flushing anything.
 */
export interface PreparedRun {
  def: ReportDefinition;
  filters: Record<string, unknown>;
  window: ReportWindow;
  period: PeriodOptions;
  granularity: Granularity;
  scope: ScopedQuery | null;
  personalColumns: boolean;
  actor: ReportActor;
  cacheKey: string;
}

/**
 * Everything a run needs, resolved once.
 *
 * Split out from `runReport` because the QUEUE path (T43.1d) needs the same
 * resolution and must reach the SAME cache key — a heavy run that wrote its
 * result under a key the inline path would not look up is a job that runs for
 * ever and is never read.
 */
export async function prepareRun(
  input: RunReportInput,
  actor: ReportActor,
  now: Date = new Date(),
): Promise<PreparedRun> {
  const def = requireReport(input.key);
  assertMayRun(def, actor);

  // One resolution chain for every surface that cuts periods — the request's
  // override, the reports-scoped setting, the instance calendar (T62.2).
  const period: PeriodOptions = await resolvedReportPeriodOptions(input.calendar);
  const timeZone = period.timeZone;
  const window = resolveWindow(def, input, timeZone, now);
  const granularity = resolveGranularity(def, input.granularity);
  const filters = validateFilters(def, input.filters);
  const scope = resolveScope(def, actor);
  const personalColumns = seesPersonalColumns(def, actor);

  const cacheKey = await reportCacheKey({
    def,
    filters,
    granularity,
    window,
    period,
    organizationId: actor.organizationId,
    scopeKey: scopeCacheKey(scope, actor.id),
    personalColumns,
  });
  return { def, filters, window, period, granularity, scope, personalColumns, actor, cacheKey };
}

/** The whole days a window spans — what the heavy threshold is measured in. */
export function windowDays(window: ReportWindow): number {
  return Math.max(1, Math.round((window.to.getTime() - window.from.getTime()) / MS_PER_DAY));
}

/** A cached answer for a prepared run, presented — or null on a miss. */
export async function servePrepared(
  prepared: PreparedRun,
  now: Date,
): Promise<RunReportOutput | null> {
  const hit = await getCachedReport(prepared.cacheKey);
  if (!hit) return null;
  return present(prepared.def, hit.result, {
    window: prepared.window,
    granularity: prepared.granularity,
    period: prepared.period,
    filters: prepared.filters,
    personalColumns: prepared.personalColumns,
    cache: {
      cached: true,
      cachedAt: hit.cachedAt,
      ageSeconds: Math.max(
        0,
        Math.round((now.getTime() - new Date(hit.cachedAt).getTime()) / 1000),
      ),
      periodClosed: hit.periodClosed,
      ttlSeconds: cacheTtlFor(prepared.def, hit.periodClosed),
    },
  });
}

/** Run a prepared report and write the answer into the cache. */
export async function executePrepared(prepared: PreparedRun, now: Date): Promise<RunReportOutput> {
  if (!prepared.scope) await recordUnscopedRun(prepared.def, prepared.actor);
  const result = await prepared.def.run({
    filters: prepared.filters,
    window: prepared.window,
    period: prepared.period,
    granularity: prepared.granularity,
    scope: prepared.scope,
    scopeWhere: scopeWhereFor(prepared.scope),
    scopeInput: scopeInputFor(prepared.scope, prepared.actor.organizationId),
    actor: prepared.actor,
    now,
    personalColumns: prepared.personalColumns,
  });
  const periodClosed = isClosedPeriod(prepared.window, now);
  const ttlSeconds = cacheTtlFor(prepared.def, periodClosed);
  const cachedAt = now.toISOString();
  await setCachedReport(prepared.cacheKey, { result, cachedAt, periodClosed }, ttlSeconds);
  return present(prepared.def, result, {
    window: prepared.window,
    granularity: prepared.granularity,
    period: prepared.period,
    filters: prepared.filters,
    personalColumns: prepared.personalColumns,
    cache: { cached: false, cachedAt, ageSeconds: 0, periodClosed, ttlSeconds },
  });
}

/**
 * Run one report, from cache when the answer cannot have changed.
 *
 * `refresh: "hard"` bypasses the read and repopulates, exactly as the
 * dashboard's hard refresh does — an operator who suspects a stale figure has
 * a way to ask again without an administrator flushing anything.
 */
export async function runReport(
  input: RunReportInput,
  actor: ReportActor,
  now: Date = new Date(),
): Promise<RunReportOutput> {
  const prepared = await prepareRun(input, actor, now);
  if (input.refresh !== "hard") {
    const hit = await servePrepared(prepared, now);
    if (hit) return hit;
  }
  return executePrepared(prepared, now);
}

function resolveGranularity(def: ReportDefinition, requested?: Granularity): Granularity {
  if (requested && def.granularities.includes(requested)) return requested;
  return def.granularities[0]!;
}

interface PresentContext {
  window: ReportWindow;
  granularity: Granularity;
  period: PeriodOptions;
  filters: Record<string, unknown>;
  personalColumns: boolean;
  cache: ReportCacheMeta;
}

/**
 * Shape the envelope.
 *
 * The personal columns are stripped HERE rather than inside a report's own
 * query, so a report author cannot forget: the cache key already separates the
 * two audiences, and the aggregate renders identically either way (T43.2c AC3).
 */
function present(
  def: ReportDefinition,
  result: ReportResult,
  ctx: PresentContext,
): RunReportOutput {
  const rows = ctx.personalColumns ? result.rows : stripPersonalColumns(def, result.rows);
  return {
    key: def.key,
    label: def.label,
    window: { from: ctx.window.fromDay, to: ctx.window.toDay },
    granularity: ctx.granularity,
    timeZone: ctx.period.timeZone,
    calendar: ctx.period.calendar,
    filters: ctx.filters,
    columns: visibleColumns(def, ctx.personalColumns),
    rows,
    series: result.series ?? [],
    meta: result.meta ?? {},
    ...(result.totalsByCurrency ? { totalsByCurrency: result.totalsByCurrency } : {}),
    cache: ctx.cache,
    rowCount: rows.length,
  };
}

/**
 * An unrestricted aggregate leaves no other trace (T43.1e AC3).
 *
 * The same reasoning as the cross-organisation READ audit above it in
 * `AuditAction`: the rows are unchanged, so without this there is no way to
 * answer "who took a total over everything".
 */
async function recordUnscopedRun(def: ReportDefinition, actor: ReportActor): Promise<void> {
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.ReportUnscopedRun,
    targetType: AuditTargetType.Report,
    targetId: def.key,
    organizationId: actor.organizationId,
    metadata: {
      report: def.key,
      reason: def.scope.kind === "unscoped" ? def.scope.reason : "",
    },
  });
}

/** The raw-SQL owner column helper report definitions use for their scope. */
export function ownerColumn(name: string): Prisma.Sql {
  return Prisma.raw(`"${name}"`);
}
