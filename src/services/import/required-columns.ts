import type { ResolvedImporter } from "./define.js";

/**
 * Which columns a file must have (T42.2a AC4, #368): asked by the parser, which
 * refuses the file, and by the catalogue, which says so before there is one.
 */

type Rules = Pick<ResolvedImporter, "match" | "optional">;
interface Column {
  readonly key: string;
  readonly readOnly: boolean;
}

/**
 * Whether a file owes this column because the import writes it. Where any one
 * match column names a record (`match.anyOf`), none of them is owed for being
 * writable either: the file's debt is one of them.
 */
export function owedToWrite({ match, optional }: Rules, column: Column): boolean {
  if (column.readOnly || optional?.includes(column.key)) return false;
  return !(match.anyOf && match.columns.includes(column.key));
}

/** Whether a file without this column is refused, whatever its other columns are. */
export function isRequiredColumn(importer: Rules, column: Column): boolean {
  const { anyOf, columns } = importer.match;
  return owedToWrite(importer, column) || (!anyOf && columns.includes(column.key));
}
