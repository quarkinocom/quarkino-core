/**
 * A minimal RFC-4180 reader for tests.
 *
 * Splitting an exported line on commas is wrong the moment a cell contains one
 * — which the export corpora deliberately do — and the failure is confusing
 * rather than obvious: the column indices shift, and an assertion reads
 * `undefined` from a row that is perfectly correct.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += character;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\r" && text[index + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      index += 1;
    } else field += character;
  }
  row.push(field);
  rows.push(row);
  return rows;
}
