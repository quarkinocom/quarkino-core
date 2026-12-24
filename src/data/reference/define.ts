import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";

/**
 * Reference data: rows an instance needs on every install and every upgrade,
 * owned by the kernel or a module (M71 T71.2, D-003 decision 1).
 *
 * A definition names a stable key per row and splits the row's fields in two
 * (D71.2):
 *
 * - `converge`: code owns the value. Every sync makes the row match the code,
 *   whatever an operator did to the rest of it (a system role's grants).
 * - `default`: a starting point the operator owns afterwards. The first sync
 *   writes it; a later sync moves it to a newer default only while the row is
 *   untouched since the sync last wrote it (a role's name).
 *
 * Every field a row carries is in exactly one of the two lists: a field in
 * neither would be written once and then never explained.
 *
 * `syncReferenceData` (`sync.ts`) applies definitions; `reference_data_ledger`
 * remembers what it last wrote, as hashes (`ledger.ts`).
 */

/** The client a definition reads and writes through: one transaction per definition. */
export type ReferenceTx = Prisma.TransactionClient;

/** The inputs an instance was installed with (D71.5), which a row may depend on. */
export interface ReferenceContext {
  /** ISO 4217: the currency money is kept in from the first order. */
  readonly baseCurrency: string;
  /** The locale a row's human-readable default is written in. */
  readonly defaultLocale: string;
  /** The instance's name, which a default may carry (the site title, an email's sender). */
  readonly siteName: string;
}

/** The context an instance has until bootstrap records its own (T71.6): D71.5's defaults. */
export const DEFAULT_REFERENCE_CONTEXT: ReferenceContext = Object.freeze({
  baseCurrency: "EUR",
  defaultLocale: "en",
  siteName: "Quarkino",
});

/** A row's field values, by field name. */
export type ReferenceFields = Readonly<Record<string, unknown>>;

/** One row as the code declares it: its stable natural key, and its fields. */
export interface ReferenceRow {
  readonly key: string;
  readonly fields: ReferenceFields;
}

/**
 * What `createMany` may say back: the keys it found already in the table and
 * took over instead of creating (a place an operator made, adopted by a pack).
 * The sync records them as "not ours" (a null hash), as it does a row edited
 * since, so a later version never overwrites what the operator wrote.
 */
export interface CreatedRows {
  kept: readonly string[];
}

/**
 * How a definition's rows are found and written. The sync decides WHAT to
 * write; the store knows WHERE, so a row may span tables (a role and its
 * grants) or carry a composite key (an organisation and a location key).
 */
export interface ReferenceStore {
  /**
   * The rows that exist among `keys`, each with at least every `converge` and
   * `default` field. A key that is absent has no row.
   */
  read(tx: ReferenceTx, keys: readonly string[]): Promise<ReadonlyMap<string, ReferenceFields>>;
  create(tx: ReferenceTx, row: ReferenceRow): Promise<void>;
  /**
   * Create several rows at once, in the order given, when the table is large
   * enough for one statement per row to matter (the division tree). Optional:
   * without it, the sync calls `create` per row.
   */
  createMany?(tx: ReferenceTx, rows: readonly ReferenceRow[]): Promise<void | CreatedRows>;
  /** Write `fields` (a subset of the row's fields) to the row with this key. */
  update(tx: ReferenceTx, key: string, fields: ReferenceFields): Promise<void>;
  /**
   * For a table that already records whether an operator changed a row (a
   * template's `isCustomized`): whether this existing row, which the ledger
   * has never seen, is untouched. Given `read`'s fields for it. Without it, a
   * row that predates the ledger with values other than the code's is never
   * overwritten, because nobody can tell an edit from an older default.
   */
  pristine?(current: ReferenceFields): boolean;
  /**
   * What has to happen outside the database once this definition's rows are
   * committed: a cache busted for the users whose answer changed. After the
   * commit and not inside the transaction, because a request that read
   * between a bust and the commit would cache the old answer again. Given the
   * keys created and the keys whose fields were written. A failure is
   * reported, and the rows stand.
   */
  afterCommit?(
    client: PrismaClient,
    changed: { created: readonly string[]; updated: readonly string[] },
  ): Promise<void>;
}

export interface ReferenceDataInput {
  /** `<domain>.<name>`, lower-case, unique across the core: `authz.system-roles`. */
  key: string;
  /** The unit that contributes it: `kernel`, or the module's id. Checked when composed. */
  owner: string;
  description: string;
  /** Definitions whose rows this one's rows need. Applied first. */
  dependsOn?: readonly string[];
  /** The release this definition first shipped in. */
  since: string;
  converge: readonly string[];
  default: readonly string[];
  /**
   * The rows, keyed. Given the install's context, and a transaction to read
   * what a row is per (the organisations a per-organisation row exists for).
   */
  rows(
    context: ReferenceContext,
    tx: ReferenceTx,
  ): readonly ReferenceRow[] | Promise<readonly ReferenceRow[]>;
  store: ReferenceStore;
}

export type ReferenceDataDefinition = Readonly<
  Omit<ReferenceDataInput, "dependsOn" | "converge" | "default"> & {
    dependsOn: readonly string[];
    converge: readonly string[];
    default: readonly string[];
  }
>;

const KEY_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * Validate and freeze one definition. What needs the other definitions (a
 * duplicate key, an unknown dependency, a cycle) is the registry's to check.
 */
export function defineReferenceData(input: ReferenceDataInput): ReferenceDataDefinition {
  const what = `Reference data "${input.key}"`;
  if (!KEY_PATTERN.test(input.key)) {
    throw new Error(`${what}: a key is "<domain>.<name>", lower-case with hyphens.`);
  }
  if (!input.owner.trim()) throw new Error(`${what} needs an owner.`);
  if (!input.description.trim()) throw new Error(`${what} needs a description.`);
  if (!input.since.trim()) throw new Error(`${what} needs the release it first shipped in.`);
  if (input.converge.length + input.default.length === 0) {
    throw new Error(`${what} declares no field: a row is only a key.`);
  }
  const both = input.converge.filter((field) => input.default.includes(field));
  if (both.length > 0) {
    throw new Error(`${what} lists ${both.join(", ")} as both converge and default.`);
  }
  for (const list of [input.converge, input.default]) {
    const repeated = list.filter((field, index) => list.indexOf(field) !== index);
    if (repeated.length > 0) throw new Error(`${what} lists ${repeated.join(", ")} twice.`);
  }
  if ((input.dependsOn ?? []).includes(input.key)) throw new Error(`${what} depends on itself.`);

  return Object.freeze({
    ...input,
    dependsOn: Object.freeze([...(input.dependsOn ?? [])]),
    converge: Object.freeze([...input.converge]),
    default: Object.freeze([...input.default]),
  });
}

/**
 * The rows a definition declares, checked: every key once, and every field in
 * `converge` or `default` and none missing. A row that breaks this fails the
 * definition before anything is written.
 */
export function checkedRows(
  definition: ReferenceDataDefinition,
  rows: readonly ReferenceRow[],
): readonly ReferenceRow[] {
  const declared = new Set([...definition.converge, ...definition.default]);
  const seen = new Set<string>();
  for (const row of rows) {
    const what = `Reference data "${definition.key}", row "${row.key}"`;
    if (!row.key) throw new Error(`Reference data "${definition.key}" has a row with no key.`);
    if (seen.has(row.key)) throw new Error(`${what} is declared twice.`);
    seen.add(row.key);
    const fields = Object.keys(row.fields);
    const unclassified = fields.filter((field) => !declared.has(field));
    if (unclassified.length > 0) {
      throw new Error(`${what} has ${unclassified.join(", ")}, in neither converge nor default.`);
    }
    const missing = [...declared].filter((field) => !(field in row.fields));
    if (missing.length > 0) throw new Error(`${what} lacks ${missing.join(", ")}.`);
  }
  return rows;
}
