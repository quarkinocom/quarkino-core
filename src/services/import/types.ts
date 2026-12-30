import type { Prisma } from "../../generated/prisma/client.js";
import type { ExportColumn, ExportColumnType, ExportScope } from "../export/types.js";

/**
 * The importer contract (M42 T42.2a).
 *
 * The mirror of `ExporterDefinition`, and the sixth registry in this codebase
 * to use the same `define.ts` / `registry.ts` / `types.ts` shape with every
 * guard throwing at MODULE LOAD.
 *
 * ## The column set is DERIVED from the paired exporter, not declared
 *
 * T42.2a AC1 asks that an importer and its exporter agree on columns, "so a
 * round trip cannot silently break". The obvious way to satisfy that is a test
 * comparing two lists. The better way is to have one list.
 *
 * So an importer names its `exporterKey` and inherits that exporter's columns
 * whole — keys, labels and types. There is nothing to compare, because there is
 * nothing to disagree. Add a column to the exporter and it appears in the file
 * the importer accepts, with the same header and the same type, in the same
 * order, on the same day.
 *
 * This is the same move `ExportColumn` makes by having no `personal` field: the
 * strongest guarantee is not a test that two sources of truth match, it is a
 * design in which the second source does not exist.
 *
 * What an importer DOES declare is the part derivation cannot know: which of
 * those columns it may write ({@link ImporterDefinition.readOnly}), how a row
 * finds the record it belongs to ({@link ImporterDefinition.match}), and what
 * writing one means.
 */

/** A column as the import sees it: the exporter's, plus whether it is written. */
export interface ImportColumn {
  key: string;
  label: string;
  /** Inherited from the exporter's column: the catalogue's word, never the file's (#20 D14). */
  labelKey?: string;
  type: ExportColumnType;
  /** For a `money` column: which column on the same row names its currency. */
  currencyKey?: string;
  /**
   * True when this column is present in the file but never written.
   *
   * Two kinds end up here. A COMPUTED export column — a lifetime order total —
   * has no stored home to write back to, and `define.ts` refuses an importer
   * that does not mark it. And a column the importer matches ON rather than
   * updates: a product reference identifies the row, and treating it as
   * writable would let a corrected spreadsheet rename records instead of
   * updating them.
   */
  readOnly: boolean;
  /**
   * The exporter column's own permission, when it has one (#758). An operator
   * without it has this column withheld: the file need not carry it, and a
   * file that does is refused (`parse-file.ts`).
   */
  permission?: string;
}

/** What a cell became, once its column's declared type was applied. */
export type ImportValue = string | number | boolean | Date | null;

/**
 * A cell that could not be read as its declared type.
 *
 * **This carries the operator's own offending value, deliberately** — the
 * opposite of the rule on a transfer job's `errorDetail`, which must never echo
 * exported data (D42.5). The two are not in tension: an export's error is about
 * data the operator may not have been entitled to see, while an import's error
 * is about data the operator supplied thirty seconds ago. A report that will
 * not say which value failed cannot be corrected, which makes it a log file
 * with extra steps (T42.2d).
 */
export interface ImportCellError {
  column: string;
  /** The message key. Rendered through the i18n catalogue, never a sentence. */
  key: string;
  /** What the operator put there, as text. See the note above. */
  value: string;
}

/** One parsed row: values by column key, or the reasons it could not be. */
export type RowOutcome =
  { ok: true; values: Record<string, ImportValue> } | { ok: false; errors: ImportCellError[] };

/** What one row will do, decided in preview and re-decided at apply. */
export type RowAction = "create" | "update" | "skip";

/**
 * Why a row was skipped, when the definition says (the operator asked "why did
 * row 812 not change?"). A message-catalogue key and the column it concerns.
 * Optional: an importer that does not give one reports a skip as it always has.
 * Beside a write it says what the row left alone (an address its customer changed).
 */
export interface SkipReason {
  key: string;
  column: string;
}

/** Everything a definition's hooks are handed. */
export interface ImportRunContext {
  scope: ExportScope;
  now: Date;
  /** The transaction the row is being applied in, for `apply`. */
  tx: Prisma.TransactionClient;
  /**
   * True while a preview runs `apply` in its rolled-back transaction. A
   * definition may skip a lock that only orders WRITES (the division tree's):
   * a long preview holding it would stop every edit in the panel for nothing.
   */
  previewing?: boolean;
}

/**
 * What a row's match rule found — and the third case is the point.
 *
 * ## Why this is not `{ id } | null`
 *
 * It was, and that shape has a silent, dangerous failure. A match rule runs
 * inside the operator's scope, so a row naming a record that EXISTS but belongs
 * to another organisation comes back "not found" — and an importer reading that
 * as null CREATES A SECOND RECORD. The operator sees a successful import that
 * quietly forked somebody else's data.
 *
 * That is the precedent's documented bug (T42.2c AC5) and it cannot be fixed in
 * the engine, because only the definition knows how to look without the
 * narrowing. So the type forces the question: a definition must say which of
 * the three happened, and there is no way to express "I did not check".
 */
export type MatchResult =
  /** A record this operator may write. */
  | { kind: "matched"; id: string }
  /** No such record anywhere — this row creates one. */
  | { kind: "none" }
  /**
   * A record exists, and this operator may not touch it.
   *
   * REFUSED and reported, never skipped and never created (T42.2c AC5). A skip
   * reports a successful import that did less than it said; a create forks the
   * record. Both are worse than telling the operator the truth.
   */
  | { kind: "out_of_scope" };

/**
 * How a row finds the record it belongs to — the definition's idempotency rule.
 *
 * `columns` is what an operator reads: which values identify a record. `find`
 * is what the engine runs. `define.ts` checks the declared columns exist,
 * because a match rule whose declared columns are not the ones it actually
 * queries is idempotency that only looks documented.
 */
export interface MatchRule {
  /** The column keys that identify an existing record, in precedence order. */
  columns: string[];
  /**
   * True where any ONE of `columns` names a record by itself, so a file owes
   * at least one of them and not each (#1383: a customer is its email, or its
   * phone). Absent, a file owes every match column, which is what a composite
   * key needs: a price without its currency names no price.
   */
  anyOf?: boolean;
  /**
   * Find the record this row refers to. See {@link MatchResult} for why the
   * return type has three cases rather than two.
   */
  find: (values: Record<string, ImportValue>, context: ImportRunContext) => Promise<MatchResult>;
}

/**
 * The preview's second answer: what the file does to what a BUYER is charged
 * (M57 T57.9, #673).
 *
 * ## Why the engine's contract is price-shaped, and says so
 *
 * M42 could not answer this and wrote down why: `PreviewRow` describes **one
 * row's action**, and a resolved effect is one row × N buyer contexts. There
 * was no shape to put the answer in. This is that shape, and it is deliberately
 * concrete — `amountMinor`, a currency, where the figure came from — rather
 * than an open `unknown` a definition fills with whatever it likes.
 *
 * A generic bag would make the engine unable to bound, label or serialise the
 * answer, which are the three things that stop this being an approximation. If
 * a second kind of effect ever arrives, {@link PreviewEffect.kind} is where it
 * widens, and the widening is a visible change to the contract rather than a
 * silent reinterpretation of a field.
 *
 * **No second resolver is written.** The prices importer calls
 * `resolvePrice` — the same pure function the storefront, the cart and the
 * order desk resolve through — inside the transaction the preview already rolls
 * back, where the post-import rows are visible.
 */

/**
 * One buyer context, labelled.
 *
 * A resolved figure with no label is worse than none: it is a number an
 * operator will read as "the" price when it is one of several. So the label is
 * two parts — a message key for what KIND of context this is, and the datum
 * that identifies it (a currency code, a price list's name) — because the kind
 * is translatable and the datum is data.
 */
export interface PreviewEffectContext {
  /** Stable machine key, referenced by every row's answer. */
  key: string;
  /** The i18n key for the kind of context — rendered, never a sentence. */
  labelKey: string;
  /** What identifies this one: a currency code, a price list's name. */
  label: string;
}

/**
 * What a buyer is charged in one context — or that there is nothing to charge.
 *
 * `{ forSale: false }` is a case rather than a zero. `resolvePrice` returns
 * `null` for a type whose `pricing_enabled` is off and for one with nothing
 * authored, and a caller must never read that as 0 — an operator told their
 * repriced product will cost nothing is being told something false.
 */
export type PreviewEffectPrice =
  | { forSale: false }
  | {
      forSale: true;
      amountMinor: number;
      /** The currency `amountMinor` is in minor units OF. */
      currency: string;
      /**
       * Where the figure came from, in the pricing's own words (commerce's
       * `PriceSource`: a price list, the authored price, a conversion, the
       * base). A string here: the engine carries it and never reads it, and
       * the kernel imports no module (M76 T76.2).
       */
      source: string;
      /** Set only for a CONVERTED price — a display courtesy, not an offer (D29.3). */
      approximate?: true;
      /** The campaign that produced this figure, when one did. */
      campaignKey?: string;
    };

/** One sampled row: the stored change, and what it does to each context. */
export interface PreviewEffectRow {
  rowNumber: number;
  /** The stored figure today. Null when this row creates the price. */
  storedBeforeMinor: number | null;
  /** The stored figure the file writes — BESIDE the resolved answer, never instead. */
  storedAfterMinor: number;
  /** One entry per context, in the order the contexts are listed. */
  charged: { contextKey: string; before: PreviewEffectPrice; after: PreviewEffectPrice }[];
}

export interface PreviewEffect {
  /** What kind of effect this is. One today; the seam for a second. */
  kind: "price";
  contexts: PreviewEffectContext[];
  rows: PreviewEffectRow[];
  /**
   * Contexts that exist and were NOT computed.
   *
   * The bound is the design — the temptation here is a cross product of every
   * currency, list and group, which is a preview nobody reads and a query count
   * nobody bounded. But a truncation that does not say it truncated is worse
   * than no answer, so the number omitted travels with the answer.
   */
  omittedContexts: number;
  /** Changing rows beyond the sample, for the same reason. */
  omittedRows: number;
}

/** One sampled row, as the effect hook receives it. */
export interface PreviewEffectSubject {
  rowNumber: number;
  values: Record<string, ImportValue>;
  action: RowAction;
  /** The record this row matched, when it matched one. */
  recordId?: string;
}

/** A code-owned importer definition — the single source of truth for one entity. */
export interface ImporterDefinition {
  /** Stable machine key, dotted snake_case. Conventionally the exporter's. */
  key: string;
  label: string;
  /** The message `label` comes from in the catalogue, in the contributing unit's namespace (#20 D14). A file keeps `label`. */
  labelKey?: string;
  description?: string;
  /** The message `description` comes from in the catalogue (#20 D14). */
  descriptionKey?: string;
  /**
   * The exporter this importer pairs with. Its columns become this one's.
   *
   * Checked at boot against the export registry, so a typo is a process that
   * does not start rather than an import that accepts nothing.
   */
  exporterKey: string;
  /**
   * The `resource.action` permission an operator needs to run this.
   *
   * A WRITE permission, and never the exporter's read one: being allowed to
   * take a file of prices out is not being allowed to put one back.
   */
  permission: string;
  /**
   * Its rows are the instance's, as its list is (#222): offered to whoever
   * speaks for the instance under `permission`, and unknown to anyone else.
   */
  instanceOnly?: true;
  /** Column keys present in the file but never written. See {@link ImportColumn}. */
  readOnly: string[];
  /**
   * Writable column keys a file may leave out (#66). Without this every writable
   * column is owed, and a column added to an exporter would refuse the files
   * people already have. A file without one leaves the stored value alone, as a
   * blank cell does.
   */
  optional?: readonly string[];
  /**
   * Past how many rows an all-or-nothing apply holds locks that people outside
   * the import wait on, for long enough that it must not happen by accident.
   *
   * All-or-nothing is one transaction, so every row it changes stays locked
   * until the last row is written. For most importers only other writers of
   * the same records wait, and that is the mode's known cost. Where somebody
   * else's ordinary write waits too (an address save names a place), the apply
   * is refused with 409 `messageKey` past `rows`, unless the caller passes
   * `acknowledgeBlocking=true`; best-effort is never refused, as it commits row
   * by row. Absent: no such refusal.
   */
  blockingApply?: { rows: number; messageKey: string };
  /**
   * Which of the exporter's filters decide this importer's column set (T57.4a).
   *
   * An exporter whose columns depend on data — a form's fields, a content
   * type's fields — declares `dynamicColumns`, and those columns reach the
   * IMPORT side too: a file the export produced is the file the import must
   * accept, or the round trip the pairing exists for stops at the first
   * instance-defined field.
   *
   * Resolving them needs the same input the export used, so an importer names
   * the subset of its exporter's filter keys that matter. `[]` — the default —
   * is a real answer rather than an omission: a customer's profile fields are
   * dynamic because they are DATA, and resolving them takes no parameter at
   * all. `content.entries` needs `["typeKey"]`, because an entry's columns are
   * its type's.
   *
   * The keys are checked at boot against the exporter's `filterSchema`, and a
   * request may send NO OTHERS — see `dynamic-columns.ts`.
   */
  columnParams?: readonly string[];
  /** How a row finds its record. */
  match: MatchRule;
  /**
   * Validate one row beyond what its column types can express.
   *
   * Cross-column rules live here — an amount that must be non-negative, a
   * currency that must exist, a date range whose end follows its start. Return
   * an empty array when the row is good.
   */
  validateRow?: (
    values: Record<string, ImportValue>,
    context: ImportRunContext,
  ) => Promise<ImportCellError[]>;
  /**
   * Write one row, inside the caller's transaction (T42.2c).
   *
   * Returns what it actually DID. `skip` is for a row that matched a record
   * already holding these values — which is what makes a re-upload of an
   * unmodified export report zero updates (T42.3d AC1) rather than rewriting
   * every row with identical data and filling the change history with noise.
   */
  apply: (
    values: Record<string, ImportValue>,
    existing: { id: string } | null,
    context: ImportRunContext,
  ) => Promise<{ action: RowAction; recordId: string; model: string; reason?: SkipReason }>;
  /**
   * What the file does to what a BUYER is charged (M57 T57.9, #673).
   *
   * OPTIONAL, and that is the whole compatibility story: an importer that does
   * not implement it produces exactly the summary it produced before, byte for
   * byte. Only prices have an answer to this question today.
   *
   * Called ONCE, inside the preview's rolled-back transaction, **after** every
   * row's `apply` — so it resolves against the POST-import state, which is the
   * state the operator is being asked to approve. Resolving before the applies
   * would show them today's figure and call it tomorrow's.
   *
   * `omittedRows` is the ENGINE's to fill: the engine chose the sample, so only
   * the engine knows how many changing rows it did not hand over. A hook that
   * reported it would be reporting a number it was never told.
   */
  previewEffect?: (
    subjects: readonly PreviewEffectSubject[],
    context: ImportRunContext,
  ) => Promise<Omit<PreviewEffect, "omittedRows">>;
  /** The Prisma model this importer writes, for the ledger and the history. */
  model: string;
}

/** What the catalogue endpoint tells the panel about one importer. */
export interface ImporterCatalogItem {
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
    readOnly: boolean;
    /** Whether a file without it is refused (`required-columns.ts`). */
    required: boolean;
  }[];
  matchColumns: string[];
  /** Whether any one of `matchColumns` is enough. */
  matchAnyOf: boolean;
  /**
   * The parameters a caller may send, and must send for a required one.
   *
   * Present so the panel can ask for them before offering an upload: an
   * importer whose columns depend on a content type cannot show its template
   * until the operator has chosen one.
   */
  columnParams: { key: string; label: string; labelKey: string | null; required: boolean }[];
}

/** An exporter column, as the import sees it. */
export function toImportColumn(column: ExportColumn, readOnly: boolean): ImportColumn {
  return {
    key: column.key,
    label: column.label,
    ...(column.labelKey ? { labelKey: column.labelKey } : {}),
    type: column.type,
    ...(column.currencyKey ? { currencyKey: column.currencyKey } : {}),
    readOnly,
    ...(column.permission ? { permission: column.permission } : {}),
  };
}
