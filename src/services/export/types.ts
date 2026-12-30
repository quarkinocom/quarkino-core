import type { AnsweredFilterSchema } from "../../i18n/filter-labels.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { OrgScope, Scope } from "../authz/scope.js";
import type { TinySchema } from "../../utils/tiny-schema.js";
import type { SpreadsheetCell } from "../../lib/spreadsheet/xlsx-writer.js";

/**
 * The exporter contract (M42 T42.1a).
 *
 * An entity gains export by DECLARING itself — a key, a permission, a column
 * set and a streaming query — and the engine does the rest: queueing,
 * formatting, storage, the signed link, scope, audit and retention. Adding an
 * exporter is a file in `definitions/` and one line in `registry.ts`; it is
 * never a route, a controller or a response schema.
 *
 * The mechanism is `defineReport`'s, which is `defineDashboardWidget`'s, which
 * is `defineBulkAction`'s — the fifth registry in this codebase to use the same
 * `define.ts` / `registry.ts` / `types.ts` shape with every guard throwing at
 * MODULE LOAD. That is deliberate to the point of being copied: a mistake in a
 * definition is a developer mistake, and a developer mistake should stop the
 * process starting rather than reach an operator as a 500 or, worse, as a file.
 *
 * ## What a definition does NOT declare, and this is the important part
 *
 * **Which of its columns are personal.** That answer lives in
 * `services/privacy/personal-data.ts`, which already answers it for every model
 * in the schema and fails closed. A definition that carried its own list would
 * be a second source of truth, and the two would disagree the first time a
 * column was added to one of them — which is the exact drift `personal-data.ts`
 * was built to end. The rule already settled for provider egress applies
 * unchanged: *if a column is person data for erasure, it is person data for
 * export.*
 *
 * So a column names its SOURCE — a model and a column on it — and
 * `personal-columns.ts` derives the rest. There is no `personal: true` field to
 * get wrong, which is a stronger guarantee than a test that the two lists
 * agree, because there is only one list.
 */

/**
 * The formats an export can be asked for.
 *
 * `jsonl` and `json` were added by M57 T57.6 because a spreadsheet is a lossy
 * transport: a 15-digit id becomes `1.00E+15`, `007` becomes `7`, a date is
 * guessed into another century. JSON carries the type the exporter declared, so
 * a migration through it is reversible. See `lib/spreadsheet/json-writer.ts`.
 *
 * The order is the order they are offered in; `csv` stays first because it is
 * still what most operators want.
 */
export const EXPORT_FORMATS = ["csv", "xlsx", "jsonl", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * What a column IS, so the writers render it without a per-exporter branch.
 *
 * `money` carries MINOR UNITS and names the column holding its currency —
 * T42.3c's round-trip contract in the type system. A formatted decimal is
 * friendlier to read and is exactly how the round trip breaks: a spreadsheet
 * reformats `1234.00` on sight and hands back something else.
 */
export const EXPORT_COLUMN_TYPES = [
  "text",
  "integer",
  "number",
  "money",
  "boolean",
  "date",
] as const;
export type ExportColumnType = (typeof EXPORT_COLUMN_TYPES)[number];

/**
 * Where a column's value comes from, so its personal-ness can be DERIVED.
 *
 * Required on every column that carries a stored value, and absent only on a
 * computed one — an order count, a resolved total — which is a fact ABOUT a
 * person's records rather than a column of them. `define.ts` refuses a source
 * naming a model the schema does not classify, so a new model cannot arrive in
 * an export without having answered `personal-data.ts` first.
 */
export interface ExportColumnSource {
  /** The Prisma model, exactly as `personal-data.ts` and `schema.prisma` spell it. */
  model: string;
  /** The field on that model. */
  column: string;
}

export interface ExportColumn {
  /** The key the definition's row mapper writes, and the import's expected column. */
  key: string;
  /** The header the file carries. */
  label: string;
  /**
   * The message the CATALOGUE shows for `label` (#20 D14). Never the file's
   * header: an import matches on `label`, so the file keeps the literal.
   */
  labelKey?: string;
  type: ExportColumnType;
  /** For a `money` column: which column on the same row names its currency. */
  currencyKey?: string;
  /**
   * The stored column behind this value, or absent for a computed one.
   *
   * A computed column must say why it is computed — otherwise "no source"
   * becomes the quiet way to keep a personal column out of the gate.
   */
  source?: ExportColumnSource;
  /** Required when `source` is absent: what this value is derived from. */
  computed?: string;
  /**
   * A permission this ONE column needs beyond the exporter's own (#758).
   *
   * For a column whose sensitivity is not personal but commercial — what a
   * shop paid for its stock is `inventory_cost`, not `inventory` (`catalog.ts`).
   * The personal-data gate cannot express it: the column is nobody's personal
   * data, it is the business's. Without the permission the default file omits
   * the column and an explicit request for it is refused (`gate.ts`), and the
   * paired importer neither requires nor accepts it (`dynamic-columns.ts`), so
   * a column an operator may not take out is one they may not put back.
   */
  permission?: string;
}

/**
 * How an exporter narrows to what its caller may see (T42.1d).
 *
 * ## The scope comes from the LIST permission, not from the export one
 *
 * That is the whole design and it is not obvious. AC1 says the exported rows
 * are exactly the rows the requester could have LISTED — so the predicate has
 * to be resolved from the permission that decides listing. Resolving it from
 * `users.export` instead would let an operator holding `users.list:own` and a
 * broader `users.export` take every row they were never able to see, and the
 * export would look perfectly correct until somebody counted them.
 *
 * So the two permissions do different jobs: `permission` decides WHETHER this
 * export may run at all, and `scope.listPermission` decides HOW FAR it reaches.
 * A caller whose grants give no list scope is refused rather than served an
 * empty file — they could not have listed anything, and telling them so is more
 * useful than a header row.
 */
export interface ExporterScopeSpec {
  /**
   * The Prisma model this export reads, so the ORGANISATION half of the
   * narrowing is decided by `scoped-tables.ts` rather than assumed.
   *
   * Not every exportable model belongs to an organisation. `User` is
   * `global_()` — an account is the instance's, not a tenant's — so adding an
   * `organizationId` predicate to a customer export would name a column that
   * does not exist and fail the whole run. Reading the answer from the map that
   * already decides it everywhere else means an exporter cannot disagree with
   * the rest of the system about who owns a row.
   */
  model: string;
  /** The `resource.action` permission whose `:own` / `:all_orgs` suffixes decide the reach. */
  listPermission: string;
  /**
   * The operator-owner column on the model being exported, when it has one.
   * `Entry.authorId` is the case that exists today.
   */
  owner?: { field: string; column: Prisma.Sql };
  /**
   * Why record ownership is not expressible here, when `owner` is absent — an
   * order's `user_id` is its CUSTOMER, not the operator who may read it, and
   * pointing the scope at it would narrow to the wrong people.
   *
   * An exporter declaring this is still SCOPED: the organisation narrowing
   * applies exactly as everywhere else. What it cannot honour is an `:own`
   * grant, and it refuses such a caller rather than silently widening them.
   */
  ownerNote?: string;
}

/** How far one export reaches, resolved from the requester's grants. */
export interface ExportScope {
  scope: Scope;
  orgScope: OrgScope;
  /**
   * The narrowing as a `where` fragment — the SAME one the list path applies.
   *
   * The definition PLACES it, because only the definition knows where the
   * organisation column lives. A model that carries its own spreads it at the
   * top level; one that inherits — `EntryPrice` from `Entry`, `OrderLine` from
   * `Order` — spreads it under the relation it inherits through, exactly as
   * `scoped-tables.ts` records. Applying it for them would mean guessing the
   * relation name, which no naming convention reliably gives.
   */
  where: Record<string, unknown>;
  organizationId: string;
  actorId: string;
}

/** Everything a definition's `stream` is handed. */
export interface ExportRunContext {
  /** Validated against `filterSchema`, merged over its declared defaults. */
  filters: Record<string, unknown>;
  scope: ExportScope;
  /** The columns actually being written, after personal-column gating. */
  columns: readonly ExportColumn[];
  /** Rows per database round trip. The engine chooses it; a definition honours it. */
  batchSize: number;
  now: Date;
}

/** A row on its way to a file: column key to cell. */
export type ExportRow = Record<string, SpreadsheetCell>;

/**
 * A code-owned exporter definition — the single source of truth for one entity.
 */
export interface ExporterDefinition {
  /** Stable machine key, dotted snake_case `area.name`, e.g. "people.customers". */
  key: string;
  label: string;
  /** The message `label` comes from in the catalogue, in the contributing unit's namespace (#20 D14). A file keeps `label`. */
  labelKey?: string;
  description?: string;
  /** The message `description` comes from in the catalogue (#20 D14). */
  descriptionKey?: string;
  /**
   * The `resource.action` permission an operator needs to run this at all
   * (D42.4's base half). Checked against M33's catalog at boot.
   */
  permission: string;
  /**
   * Its rows are the instance's, as its list is (#222): offered to whoever
   * speaks for the instance under `permission`, and unknown to anyone else.
   */
  instanceOnly?: true;
  /**
   * The ADDITIONAL permission that unlocks the personal columns (D42.4).
   *
   * Required when any column's source is personal, refused otherwise. A
   * three-segment sub-resource by convention — `users.personal.export` — so
   * that a two-segment wildcard can never cover it. See `catalog.ts`.
   */
  personalColumnPermission?: string;
  /**
   * The default sheet name and the stem of the generated file's name.
   *
   * Not derived from the key: `people.customers` would make a filename with a
   * dot in the middle, which is the one thing a downloaded file must not have.
   */
  fileStem: string;
  /** How this export narrows to what its caller may see. */
  scope: ExporterScopeSpec;
  /** Declared, and validated per request. A filter it does not declare is refused. */
  filterSchema: TinySchema;
  /**
   * The admin list screen this exporter is the file version of (M57 T57.8).
   *
   * A key of `ADMIN_RESOURCES`, checked at boot. It exists so a saved view can
   * only drive the export of the screen it was saved on: a view of the ORDERS
   * grid cited on a customer export would be a filter set that happens to
   * coerce, producing a file for a question nobody asked.
   *
   * ABSENT is meaningful and is the default. An exporter with no admin grid —
   * prices, redirects — has no view that could belong to it, and citing one is
   * refused. Declaring a resource for such an exporter to "make it work" would
   * be inventing a screen.
   */
  savedViewResource?: string;
  /** Every column this exporter can write, in file order. */
  columns: ExportColumn[];
  /**
   * Columns that only exist once the filters are known (T42.1g, T42.3a).
   *
   * Two entities in this milestone genuinely have them: a form's submissions
   * carry one column per FIELD of that form, and a customer carries one per
   * dynamic profile field the instance has defined. Neither set is knowable at
   * boot, because both are data.
   *
   * They are validated by the SAME rules as the static ones, at the moment they
   * are produced — including naming a source so `personal-data.ts` can be asked
   * whether they are a person's. A dynamic column is not a way around the gate;
   * it is a column whose existence is late, not whose rules are looser.
   *
   * Appended AFTER `columns`, always, because the file's leading columns are
   * the ones a human reads first and a dynamic set that reordered them would
   * make two exports of the same entity look like two different files.
   *
   * It is handed the resolved SCOPE as well as the filters, because resolving
   * the set is itself a read: a form's fields are rows, and reading the wrong
   * organisation's form would disclose its field LABELS even though not one of
   * its submissions could ever reach the file.
   */
  dynamicColumns?: (
    filters: Record<string, unknown>,
    scope: ExportScope,
  ) => Promise<ExportColumn[]>;
  /**
   * The keyset column the stream pages on, as it appears in an `orderBy`.
   *
   * Keyset, never offset: an `OFFSET 900000` re-walks nine hundred thousand
   * rows to skip them, so a naive paged export gets quadratically slower and
   * looks fine on the first three pages.
   */
  cursorField: string;
  /**
   * Read one page. Returns fewer than `batchSize` rows exactly once, at the end.
   *
   * The engine calls this repeatedly with the last row's cursor, so a
   * definition never holds a result set — which is the whole of T42.1b AC1 and
   * the precise thing the Quark precedent got wrong.
   */
  page: (context: ExportRunContext, after: string | null) => Promise<ExportPage>;
  /**
   * How many rows this export WILL produce, for progress and for the row-count
   * assertions T42.1d AC1 rests on. The same `where` the pages use.
   */
  count: (context: ExportRunContext) => Promise<number>;
}

/** One page of rows, with the cursor the next call resumes from. */
export interface ExportPage {
  rows: ExportRow[];
  /** The last row's cursor value; null when the page is the last one. */
  nextCursor: string | null;
}

/** What the catalog endpoint tells the panel about one exporter. */
export interface ExporterCatalogItem {
  key: string;
  label: string;
  /** Null when the label is a literal. */
  labelKey: string | null;
  description?: string;
  descriptionKey?: string | null;
  columns: {
    key: string;
    label: string;
    labelKey: string | null;
    type: ExportColumnType;
    personal: boolean;
  }[];
  /** Whether THIS caller may include the personal columns. */
  mayIncludePersonal: boolean;
  /** Each filter with its words in the request's language. */
  filterSchema: AnsweredFilterSchema;
  formats: readonly ExportFormat[];
}
