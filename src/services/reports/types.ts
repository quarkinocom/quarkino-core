import type { AnsweredFilterSchema } from "../../i18n/filter-labels.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { OrgScope, ScopedQuery } from "../authz/scope.js";
import type { TinySchema } from "../../utils/tiny-schema.js";
import type { Granularity, PeriodOptions } from "./period.js";

/**
 * The report contract (M43 T43.1a).
 *
 * A report is a DECLARATION — filters, a query, a shape, a cache policy and a
 * permission — and the engine does everything else: validation, scoping,
 * caching, paging, series and export columns. Adding a report is a file in
 * `definitions/` and one line in `registry.ts`; it is never a route, a
 * controller or a response schema.
 *
 * The mechanism is `defineDashboardWidget`'s, deliberately: key validated
 * against a dotted snake_case pattern, the gate checked against a real
 * registry, the cache lifetime declared per definition, and every guard
 * throwing at MODULE LOAD so a mistake surfaces in development rather than on
 * an operator's screen.
 *
 * ## Why the gate is a PERMISSION and not a `Capability`
 *
 * The widget registry checks `capability` against `CAPABILITIES` because that
 * is what existed when it was written. The routes have moved on: since M33 an
 * endpoint declares a `resource.action` permission and the catalog is the
 * registry it is checked against. A report engine gating on the coarse enum
 * would have exactly one usable value here — `orders:manage` — which is the
 * problem T43.1b names: the current report routes gate the whole file on it,
 * and that is too coarse the moment a customer report and a stock report sit
 * beside a sales one. So the declaration names `orders.report`,
 * `users.report` or `inventory.report`, all of which the catalog already
 * declares, and the boot guard checks the catalog.
 */

/** Grouping for the panel's report picker. */
export const REPORT_CATEGORIES = ["commerce", "catalog", "people", "tax", "operations"] as const;
/**
 * The kernel's five, or a module's own (M81 T81.19): `<unit>.<name>`, declared
 * through `reportCategories` (`vocabulary.ts`). A bare word outside the five
 * is still a compile error.
 */
export type ReportCategory = (typeof REPORT_CATEGORIES)[number] | `${string}.${string}`;

/** A cell. Reports carry aggregates, never blobs — a row is flat by contract. */
export type ReportCell = string | number | boolean | null;
export type ReportRow = Record<string, ReportCell>;

/**
 * What a column IS, so the export renders it without a per-report writer.
 *
 * `money` carries minor units and names its currency column, because the one
 * mistake a report export makes is printing 1234 as €1,234. `count` and
 * `number` differ only in that a count is an integer by construction.
 */
export type ReportColumnType = "text" | "number" | "integer" | "money" | "percent" | "date";

export interface ReportColumn {
  /** The key on every row. */
  key: string;
  /** Default English header: what is shown where `labelKey` has no message. */
  label: string;
  /**
   * The header's message, in the namespace of the unit that contributes the
   * report (#20 D14, D-012 G). Explicit, never derived; a module outside the
   * core may omit it, and then `label` is shown as it is.
   */
  labelKey?: string;
  type: ReportColumnType;
  /**
   * For a `money` column: which column on the same row names its currency.
   * Required, so a figure can never be exported without its unit (T43.3a AC3).
   */
  currencyKey?: string;
  /**
   * Personal data — a name, an email, an address (M42 T42.0a's discipline).
   * The engine drops these columns for an actor without the report's
   * `personalColumnPermission`, and the aggregate still renders (T43.2c AC3).
   *
   * Never written by hand where it is TRUE: `defineReport` requires a column
   * claiming to be personal to name its {@link source}, and derives the answer
   * from `personal-data.ts`. See there for why.
   */
  personal?: boolean;
  /**
   * The stored column this value came from, for a column that carries one
   * (M43 T43.3d).
   *
   * ## Why a report column has a source at all
   *
   * Almost none of them do: a report row is an AGGREGATE — a count, a total, a
   * rank — which is a fact about somebody's records rather than a column of
   * them. Those name nothing here and are not personal, which is the same
   * answer `personal-columns.ts` gives a computed export column.
   *
   * The exception is a report that carries an IDENTIFIER so the aggregate can
   * be acted on: the customer-value report lists an email beside each row's
   * figures. That is a person's column, and once T43.3d makes a report
   * exportable it leaves the building through M42's engine — which requires a
   * reason and writes its own disclosure audit entry for exactly this.
   *
   * So the source is named and the personal-ness is DERIVED from it, by the
   * same map that answers the question for erasure and for export. M42's rule,
   * applied unchanged: *if a column is person data for erasure, it is person
   * data for export* — and there is one list rather than three that drift.
   */
  source?: { model: string; column: string };
}

/** A point on a series. `t` is the period key or the category label. */
export interface ReportSeriesPoint {
  t: string;
  v: number;
}

/**
 * One labelled series on a report (T43.3a).
 *
 * `unit` and `minorUnits` are not decoration: a money series drawn as if its
 * values were major units is off by a hundred, and the panel cannot tell from
 * the numbers alone.
 */
export interface ReportSeries {
  key: string;
  label: string;
  axis: "time" | "category";
  unit: ReportColumnType;
  /** For a money series: the currency its points are counted in. */
  currency?: string;
  /** True when the points are minor units (cents) rather than whole units. */
  minorUnits?: boolean;
  points: ReportSeriesPoint[];
}

/** What a definition declares about the series it will return. */
export interface ReportSeriesSpec {
  key: string;
  label: string;
  /** The label's message, as a column's `labelKey` (#20 D14). */
  labelKey?: string;
  axis: "time" | "category";
  unit: ReportColumnType;
  minorUnits?: boolean;
}

/**
 * The cache policy (T43.1c).
 *
 * `dataset` is what an invalidation hook names. A backdated order bumps
 * `orders`; a stock correction bumps `inventory`; neither touches the other's
 * cached answers.
 */
export interface ReportCachePolicy {
  dataset: ReportDataset;
  /**
   * How stale an OPEN period's answer may be, in seconds — T43.0a's freshness
   * tolerance. A closed period ignores this: its answer cannot change, so it
   * is cached until something invalidates it.
   */
  openPeriodTtlSeconds: number;
}

/**
 * The data families a cached answer can be invalidated by.
 *
 * A dataset names the TABLES a report reads, not the subject it is about. The
 * customer-value report is about customers and reads ORDERS, so it declares
 * `orders` — a `customers` dataset nothing ever bumped would leave it stale for
 * a month while looking correctly configured.
 *
 * `notifications` is the one dataset with no invalidation hook, and that is a
 * decision rather than the omission the paragraph above warns about. A closed
 * period cannot reopen here: `notification_attempts` is append-only and each
 * row carries the cost the provider charged AT SEND, written once and never
 * revised. Nothing can land in a past window afterwards, so there is no writing
 * path to enumerate — which is exactly the property `orders` and `inventory`
 * lack. What a later feature must not do is start UPDATING an attempt's cost
 * without adding a bump here.
 *
 * `prices` (M55 T55.3) is the SECOND such dataset, on the same argument and
 * with the same obligation attached. A price bar is only ever written for the
 * civil day it is observed on — every writer takes `at` and defaults it to now
 * — so a past window cannot acquire a bar it did not already have, and there
 * is no backdated write to enumerate. A coarse epoch bump would in fact be
 * WRONG here rather than merely unnecessary: it retires closed periods too, and
 * a price edit would throw away a year-wide aggregate that cannot have changed.
 * Today's series is kept fresh by a short `openPeriodTtlSeconds` instead.
 *
 * The obligation: if anything ever folds an observation into a PAST day — a
 * late-arriving import, a corrected bar — that path must bring an invalidation
 * hook with it, and this paragraph stops being true.
 */
export const REPORT_DATASETS = ["orders", "inventory", "notifications", "prices"] as const;
/**
 * The kernel's four, or a module's own (M81 T81.19): `<unit>.<name>`, declared
 * through `reportDatasets` with how a closed period of it is invalidated
 * (`vocabulary.ts`). A bare word outside the four is still a compile error.
 */
export type ReportDataset = (typeof REPORT_DATASETS)[number] | `${string}.${string}`;

/**
 * How a report narrows to what its caller may see (T43.1e).
 *
 * A definition is either scoped through the SHARED helper — naming the
 * permission the scope is read from and the owner column it narrows on — or
 * explicitly `unscoped`, which requires its own permission and is recorded.
 * There is no third state: a definition that declares neither fails at boot,
 * because "nobody wrote down whether this aggregate is narrowed" is exactly
 * how a total silently becomes the instance's rather than the caller's.
 */
export type ReportScope =
  | {
      kind: "scoped";
      /** The permission whose `:own` / `:all_orgs` suffixes decide the reach. */
      permission: string;
      /**
       * The operator-owner column on the model being aggregated, when it has
       * one. `Entry.authorId` is the case that exists today.
       */
      owner?: { field: string; column: Prisma.Sql };
      /**
       * Why record ownership is not expressible here, when `owner` is absent —
       * an order's `user_id` is its CUSTOMER, not the operator who may read it,
       * and pointing the scope at it would narrow to the wrong people.
       *
       * A report declaring this is still SCOPED: the organisation narrowing
       * applies exactly as it does everywhere else. What it cannot honour is an
       * `:own` grant, and it refuses such a caller rather than silently
       * widening them to `all`.
       */
      ownerNote?: string;
    }
  | {
      kind: "unscoped";
      /** Why this report cannot be narrowed — printed in the ops record. */
      reason: string;
    };

/** The window a report runs over, bounded in the shop's zone (#534). */
export interface ReportWindow {
  /** Inclusive Gregorian day strings, exactly as requested. */
  fromDay: string;
  toDay: string;
  /** The instants those days bound, in the reporting timezone. */
  from: Date;
  to: Date;
}

/**
 * The narrowing a report's repository is handed.
 *
 * Deliberately the INPUTS to `whereForOrg`/`sqlForOrg` rather than a
 * ready-made `where` fragment. A repository that took the fragment would be
 * trusting its caller to have built it — and "a parameter is not a control" is
 * the exact defect M33 T33.3c had to add a second rule to catch. Every report
 * read therefore calls the shared helper itself, with the reach this caller
 * resolved, which is also what `organization-scope-reads.test.ts` checks.
 *
 * `recordWhere` is the ownership half `scopedQuery` produced. It is empty for
 * every report today — none of the models they aggregate has an operator-owner
 * column — and it travels anyway, so a report over a model that grows one
 * narrows without anybody remembering to add it.
 */
export interface ReportScopeInput {
  organizationId: string;
  orgScope: OrgScope;
  recordWhere: Record<string, unknown>;
}

/** Everything a report's `run` is handed. */
export interface ReportRunContext {
  /** Validated against `filterSchema`, merged over its declared defaults. */
  filters: Record<string, unknown>;
  window: ReportWindow;
  period: PeriodOptions;
  granularity: Granularity;
  /**
   * The narrowing to apply, already resolved through `scopedQuery`. Null only
   * for an `unscoped` definition — and a run never reaches here at all when
   * the caller's grants give no scope, so `allowed` is always true.
   */
  scope: ScopedQuery | null;
  /**
   * The same narrowing as a plain `where` fragment, for a read simple enough
   * to spread it. `ScopedQuery.where` is typed `Prisma.EntryWhereInput`
   * because the record scope was built for entries; the fragment itself only
   * ever holds `organizationId` and the declared owner field, both of which
   * exist on the models reports aggregate.
   */
  scopeWhere: Record<string, unknown>;
  /**
   * The narrowing as the helper's own INPUTS, for a read in a repository —
   * see {@link ReportScopeInput} for why a repository takes these rather than
   * the fragment above.
   */
  scopeInput: ReportScopeInput;
  actor: ReportActor;
  now: Date;
  /** Whether the caller may see this report's `personal` columns. */
  personalColumns: boolean;
}

/** Who is running the report. */
export interface ReportActor {
  id: string;
  organizationId: string;
  /** The expanded `resource.action[:scope]` grants this caller holds. */
  grants: readonly string[];
}

/** What a `run` returns. Rows always; series when the definition declares them. */
export interface ReportResult {
  rows: ReportRow[];
  series?: ReportSeries[];
  /**
   * Report-level facts the numbers cannot carry — the `basis` a best-seller
   * list was counted on (D43.2), the note explaining a blank column. Flat, and
   * part of the cached value.
   */
  meta?: Record<string, ReportCell>;
  /**
   * What the whole report came to, a row per currency (#222), for a report of
   * money: beside `meta`, which is flat, and never one sum of several.
   */
  totalsByCurrency?: ReportRow[];
}

/**
 * DRILL-THROUGH — opening the records behind a number (M59 T59.2, #399).
 *
 * ## The two ways this goes wrong, and the decision that avoids both
 *
 * A cell reading 43 that opens onto 41 records destroys confidence in the
 * detail AND in the summary, which is worse than having no drill-through at
 * all. There are exactly two ways to get it right, and D59.1 chose the second:
 *
 * 1. **Store the record ids with the number.** `meta` is cached WITH the
 *    result, so this multiplies every cached answer by the size of the sets
 *    behind it — and the stored set goes stale the moment anything is written,
 *    while still looking authoritative.
 * 2. **Recompute** the metric's own query with the cell's grouping keys applied
 *    as filters. Nothing is stored, nothing goes stale — but the recomputation
 *    happens NOW and the number on the operator's screen was written at 09:14.
 *
 * So the recomputation is BOUND to the summary's `cachedAt`. The engine finds
 * the exact cached answer the caller's number came from, reads the cell out of
 * it, and compares it against the figure the record page recomputes. They agree
 * — the detail is the detail behind that number, and it is served. They do not
 * — the world moved between the two, and the drill-through says so.
 *
 * **That refusal is a feature, and it is the part that will look like a bug.**
 * It fires exactly when somebody is investigating something that moved, which
 * is the only occasion anybody opens a drill-through at all. Answering "as at
 * now" under a number from twenty minutes ago passes every manual test — the
 * cache is warm, the data has not moved — and fails silently in the one case
 * the feature exists for. A report that admits a limit keeps the trust that a
 * report which guesses loses. Do not "fix" this into a fresh answer.
 */
export interface ReportDrillThrough {
  /**
   * The row columns whose values identify a cell — the grouping keys.
   *
   * Named against the report's OWN declared columns rather than carried as a
   * separate blob on every row: the values are already there, the caller sends
   * back the ones this names, and the cache does not grow by a byte. The boot
   * guard refuses a key that is not a declared column, so the panel can never
   * be told to send a field the rows do not have.
   */
  keys: string[];
  /**
   * The columns a caller may drill INTO — the cell's own figure.
   *
   * Not every number on a row qualifies. A measure is drillable only when it is
   * an aggregate OVER THE RECORDS this drill-through returns, because that is
   * the equality the engine checks before it serves anything. A figure that
   * nets a second table against the first is not that, and declaring it here
   * would make every drill-through of it refuse.
   */
  measures: string[];
  /**
   * The permission that lets a caller read the RECORDS, as distinct from the
   * aggregate over them.
   *
   * 🔒 The security heart of the task. Report permissions are granted widely
   * precisely BECAUSE a report is an aggregate — "how many orders came from
   * Milan" is a business figure, "which orders" is the customer list. An
   * aggregate is not a licence to read its inputs.
   *
   * The boot guard refuses a value equal to the report's own permission: a
   * drill-through gated on the same right the summary needed grants by default
   * exactly what this field exists to withhold, and no test could tell the
   * difference.
   */
  recordPermission: string;
  /**
   * The permission that unlocks the record page's identifying columns, on the
   * report's own `personalColumnPermission` rule — required when any column
   * here declares `personal`, refused when none does.
   *
   * 🔒 Declared SEPARATELY from the report's, and needed even where the summary
   * needed none: a cohort count is anonymous, and the customers in the cohort
   * are not. A report whose own columns are pure aggregate legitimately names
   * no personal permission, and its drill-through still must.
   */
  personalColumnPermission?: string;
  /** The record page's columns, under the report's own column rules. */
  columns: ReportColumn[];
  run: (ctx: ReportDrillContext) => Promise<ReportDrillPage>;
}

/** Everything a drill-through's `run` is handed. */
export interface ReportDrillContext {
  /** The grouping-key values identifying the cell, keyed by column. */
  cell: Record<string, ReportCell>;
  /** Which declared measure the caller opened. */
  measure: string;
  window: ReportWindow;
  period: PeriodOptions;
  granularity: Granularity;
  /** The summary's own validated filters — the drill applies the SAME ones. */
  filters: Record<string, unknown>;
  /**
   * 🔒 Narrowing resolved INDEPENDENTLY for this request, never inherited from
   * the summary's having been narrowed (T59.2 AC 8). A drill-through that
   * trusted the caller to have been narrowed already is "a parameter is not a
   * control" wearing a different hat.
   */
  scopeInput: ReportScopeInput;
  scopeWhere: Record<string, unknown>;
  actor: ReportActor;
  /** Bounded paging. The total is counted in SQL, never by materialising. */
  page: { skip: number; take: number };
  now: Date;
}

/** One page of records behind a cell. */
export interface ReportDrillPage {
  records: ReportRow[];
  /**
   * Every record behind the cell, before paging — counted in the database
   * (T59.2 AC 9). A cell backed by a million records must not be materialised
   * to be counted.
   */
  total: number;
  /**
   * The cell's own figure, recomputed over the WHOLE record set the page was
   * drawn from — not over the page.
   *
   * This is the number the engine compares against the summary's cell before it
   * serves anything, and it is where a fan-out shows up: a drill-through that
   * returns one row per JOINED LINE rather than one per record reports more
   * than the cell claimed, and is refused rather than served.
   */
  measure: number;
}

/**
 * A code-owned report definition — the single source of truth.
 *
 * ## What this interface costs, and where that is measured
 *
 * `test/unit/report-definition-cost.test.ts` pins the exact set of REQUIRED
 * fields below, and writes out the smallest legal declaration as a literal.
 * Adding an OPTIONAL field is free and needs no ceremony: the eleven reports
 * that predate it, and every report after, simply do not state it. Adding a
 * REQUIRED one is a tax collected from all of them, and that test fails in two
 * directions — `tsc` on the pinned set, and the suite on the minimal literal —
 * so the merge request adding it has to name the field and say why it could
 * not be optional.
 *
 * That is not a prohibition. It is the conversation this factory's own comment
 * asks for: the precedent it was written against shipped the framework and two
 * reports in six years, and it got there one reasonable field at a time.
 */
export interface ReportDefinition {
  /** Stable machine key, dotted snake_case `area.name`, e.g. "commerce.best_sellers". */
  key: string;
  /** In English: what is shown where `labelKey` has no message. */
  label: string;
  /** The label's message, in the contributing unit's namespace (#20 D14, D-012 G). */
  labelKey?: string;
  description?: string;
  /** The description's message, as `labelKey`. */
  descriptionKey?: string;
  category: ReportCategory;
  /** The `resource.action` permission from M33's catalog. */
  permission: string;
  /**
   * The permission that additionally unlocks the `personal` columns. Required
   * when any column declares `personal`, refused otherwise — a report with no
   * identifying column has nothing to unlock.
   */
  personalColumnPermission?: string;
  /** Declared, and validated per request. A filter not in it is refused. */
  filterSchema: TinySchema;
  /** The default window when the caller names none, in whole days. */
  defaultRangeDays: number;
  /** Which granularities this report accepts; the first is its default. */
  granularities: Granularity[];
  cachePolicy: ReportCachePolicy;
  scope: ReportScope;
  columns: ReportColumn[];
  series?: ReportSeriesSpec[];
  /**
   * True when this report must not run inline (T43.1d). The request returns a
   * handle, the work happens on the queue, and the result lands in the same
   * cache.
   */
  heavy?: boolean;
  /**
   * The runtime threshold beside the flag: a window longer than this many days
   * is queued even when the report is ordinarily instant. A report that
   * answers in fifty milliseconds over a month does not over five years, and
   * the size of the ask is the only thing that knows which one this is.
   */
  heavyAboveDays?: number;
  /**
   * Where this report sits when several heavy runs are queued at once. Lower
   * runs first; `DEFAULT_QUEUE_PRIORITY` when unstated.
   *
   * The ordering is by WHO IS BLOCKED WAITING, not by cost. Somebody runs
   * revenue or the tax report against a deadline and is sitting in front of it;
   * nobody waits on customer value. Ordering by cost would put the cheap
   * reports first and leave the person with the deadline behind them.
   */
  queuePriority?: number;
  /**
   * The numeric `meta` keys a schedule may set an anomaly band on (M59 T59.3).
   *
   * OPTIONAL, and absence means this report supports no anomaly rule at all —
   * which is the right default. Almost every number a report produces is one
   * nobody would sensibly alert on, and a rule naming a metric the report does
   * not produce is a band that evaluates nothing and fails silently. So a
   * report says which of its figures MEANS something as a signal, and a rule
   * naming anything else is refused when it is written rather than being a
   * quiet no-op for a year.
   *
   * Optional rather than required deliberately: the eleven reports that predate
   * this feature ignore it and cost nothing — see
   * `test/unit/report-definition-cost.test.ts` for why that distinction is the
   * one that matters.
   */
  alertMetrics?: string[];
  /** What each of `alertMetrics` is called: its column's own word, as a rule. */
  alertMetricLabels?: Readonly<Record<string, { label: string; labelKey?: string }>>;
  /**
   * The records behind this report's numbers (M59 T59.2), or absent.
   *
   * OPTIONAL, and absence is the default (D59.4): a report that offers no
   * drill-through says nothing at all, and the endpoint refuses cleanly. A
   * required field here would be a tax on all eleven reports that predate the
   * feature — see `test/unit/report-definition-cost.test.ts`.
   */
  drillThrough?: ReportDrillThrough;
  run: (ctx: ReportRunContext) => Promise<ReportResult>;
}

/** The metadata-only DTO the list endpoint serves — never the `run` function. */
/** A column, or a series spec, as answered: `labelKey` null where the label is a literal (#20 D14). */
export type AnsweredLabel<T extends { labelKey?: string }> = Omit<T, "labelKey"> & {
  labelKey: string | null;
};

export interface ReportCatalogItem {
  key: string;
  /** In the request's language where `labelKey` has a message, else the literal. */
  label: string;
  labelKey: string | null;
  description?: string;
  descriptionKey?: string | null;
  category: ReportCategory;
  permission: string;
  /** Each filter with its words in the request's language. */
  filterSchema: AnsweredFilterSchema;
  defaultRangeDays: number;
  granularities: Granularity[];
  columns: AnsweredLabel<ReportColumn>[];
  series: AnsweredLabel<ReportSeriesSpec>[];
  heavy: boolean;
  scoped: boolean;
  openPeriodTtlSeconds: number;
  /** The metrics a schedule may set an anomaly band on; empty when none. */
  alertMetrics: string[];
  /** The same metrics, in the same order, each in the request's language. */
  alertMetricLabels: { key: string; label: string; labelKey: string | null }[];
  /**
   * What may be drilled into, or null (M59 T59.2 AC 1).
   *
   * The keys name the row columns whose values identify a cell, so the panel
   * sends back a declared set rather than guessing at a blob; the measures name
   * the figures a cell may be opened on. `run`, `recordPermission` and the
   * permissions never leave the server.
   */
  drillThrough: {
    keys: string[];
    measures: string[];
    columns: AnsweredLabel<ReportColumn>[];
  } | null;
}
