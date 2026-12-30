import { readFileSync } from "node:fs";

/**
 * The text of a schema file as a guard reads it: without the names its shapes
 * have in the OpenAPI document (`src/models/named-schema.ts`).
 *
 * A guard that finds schemas by their text looks for `const x = { … }`. A named
 * one is `const x = namedSchema("X", { … })`, and a guard that does not know the
 * wrapper does not fail on it: it sees one schema fewer, and passes. So every
 * reader of schema source takes the text from here, where
 * `namedSchema("X", <schema>)` is `<schema>` again.
 * `test/unit/schema-source-names.test.ts` holds the readers to that.
 */
const WRAPPER = /\bnamedSchema\(\s*"\w+",\s*/g;

/** The index of the `)` that closes the `(` before `start`: quotes and comments skipped. */
function closing(source: string, start: number): number {
  let depth = 1;
  for (let i = start; i < source.length; i++) {
    const c = source[i]!;
    if (c === "/" && source[i + 1] === "/") {
      i = source.indexOf("\n", i);
      if (i === -1) return -1;
    } else if (c === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i + 2) + 1;
      if (i === 0) return -1;
    } else if (c === '"' || c === "'" || c === "`") {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === "\\") i++;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

export function withoutSchemaNames(source: string): string {
  let text = source;
  for (;;) {
    WRAPPER.lastIndex = 0;
    const found = WRAPPER.exec(text);
    if (!found) return text;
    const start = found.index + found[0].length;
    const end = closing(text, start);
    if (end === -1) throw new Error(`A namedSchema( that never closes: ${found[0].trim()}`);
    const schema = text.slice(start, end).replace(/,?\s*$/, "");
    text = text.slice(0, found.index) + schema + text.slice(end + 1);
  }
}

/** A source file, its schemas without their names. */
export const readSchemaSource = (file: string): string =>
  withoutSchemaNames(readFileSync(file, "utf8"));
