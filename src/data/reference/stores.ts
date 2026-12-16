import type { ReferenceFields, ReferenceStore, ReferenceTx } from "./define.js";

/**
 * The store most reference data needs (M71 T71.3): one table, one unique key
 * column, and the row's fields as columns of the same names.
 */

type Row = Record<string, unknown>;

/** The part of a Prisma model delegate the store uses. */
interface TableDelegate {
  findMany(args: { where: Row }): Promise<Row[]>;
  create(args: { data: Row }): Promise<unknown>;
  createMany?(args: { data: Row[] }): Promise<unknown>;
  update(args: { where: Row; data: Row }): Promise<Row>;
}

export interface TableStoreOptions {
  /** The model: `(tx) => tx.setting`. */
  table: (tx: ReferenceTx) => unknown;
  /** The unique column the row key is: `key`, `code`. */
  keyColumn: string;
  /** The columns read back as the row's fields. */
  fields: readonly string[];
  /** A read row as fields, when a column needs normalising (a `Decimal` as its string). */
  toFields?: (row: Row) => ReferenceFields;
  /** Fields as a write's data, when a value needs translating (a JSON `null`). */
  toData?: (fields: ReferenceFields) => Row;
  /** Run after an update, in the same transaction: a change record. */
  afterUpdate?: (tx: ReferenceTx, before: Row | undefined, after: Row) => Promise<void>;
  /** The table's own record of an operator's edit, when it keeps one. */
  pristine?: (current: ReferenceFields) => boolean;
}

export function tableStore(options: TableStoreOptions): ReferenceStore {
  const delegate = (tx: ReferenceTx) => options.table(tx) as TableDelegate;
  const toFields =
    options.toFields ??
    ((row: Row) => Object.fromEntries(options.fields.map((field) => [field, row[field]])));
  const toData = options.toData ?? ((fields: ReferenceFields) => ({ ...fields }));

  return {
    async read(tx, keys) {
      const rows = await delegate(tx).findMany({
        where: { [options.keyColumn]: { in: [...keys] } },
      });
      return new Map(rows.map((row) => [String(row[options.keyColumn]), toFields(row)]));
    },
    async create(tx, row) {
      await delegate(tx).create({ data: { [options.keyColumn]: row.key, ...toData(row.fields) } });
    },
    async update(tx, key, fields) {
      const where = { [options.keyColumn]: key };
      const before = options.afterUpdate ? (await delegate(tx).findMany({ where }))[0] : undefined;
      const after = await delegate(tx).update({ where, data: toData(fields) });
      await options.afterUpdate?.(tx, before, after);
    },
    ...(options.pristine ? { pristine: options.pristine } : {}),
  };
}
