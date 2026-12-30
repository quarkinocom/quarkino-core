import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutSchemaNames } from "../helpers/schema-source.js";

/** A guard that reads schemas by their text sees through a schema's name (#20, 1465 A5). */

const TESTS = join(import.meta.dirname, "..");

/** Reads the models folder and needs no wrapper taken off, with the reason. */
const READS_NO_SCHEMA_TEXT: Readonly<Record<string, string>> = {
  "endpoint/_meta/source-layers.test.ts": "it lists the files and opens none.",
  "unit/assist-registry.test.ts": "it looks for a word in the whole file, wrapper or not.",
  "endpoint/_meta/provider-capability-flags.test.ts":
    "it looks for a flag's name in the whole file, wrapper or not.",
  "unit/list-date-calendar.test.ts":
    "it imports each file and reads the text only for a call to `defineListContract`.",
  "helpers/schema-source.ts": "it is the reader.",
  "unit/schema-source-names.test.ts": "it is this test.",
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("withoutSchemaNames", () => {
  it.each([
    ['const a = namedSchema("A", { x: 1 } as const);', "const a = { x: 1 } as const;"],
    ['const a = namedSchema("A", other);', "const a = other;"],
    ['items: namedSchema("A", {\n  x: f(")"),\n}),', 'items: {\n  x: f(")"),\n},'],
    [
      'const a = namedSchema("A", { b: namedSchema("B", { c: 1 }), // a ) here\n d: 2 });',
      "const a = { b: { c: 1 }, // a ) here\n d: 2 };",
    ],
    ['namedSchema(\n  "A",\n  { x: 1 },\n)', "{ x: 1 }"],
    ["const a = { x: 1 };", "const a = { x: 1 };"],
  ])("%j", (source, plain) => {
    expect(withoutSchemaNames(source)).toBe(plain);
  });

  it("refuses a call that never closes, rather than reading half a file", () => {
    expect(() => withoutSchemaNames('namedSchema("A", { x: 1 }')).toThrow(/never closes/);
  });
});

describe("the readers of schema source", () => {
  it("each takes it from readSchemaSource, so a named schema is not one fewer", () => {
    const readers = walk(TESTS)
      .map((path) => ({ file: relative(TESTS, path), text: readFileSync(path, "utf8") }))
      .filter(
        ({ text }) =>
          /layerDirs\([^"]*"models"/.test(text) ||
          (/readFileSync/.test(text) && /"src\/models\/[^"]*\.schemas\.ts"/.test(text)) ||
          /namedSchema\\/.test(text),
      );
    expect(readers.length, "no reader found: the test proves nothing").toBeGreaterThan(4);
    expect(
      readers
        .filter(
          ({ file, text }) => !(file in READS_NO_SCHEMA_TEXT || /readSchemaSource/.test(text)),
        )
        .map(({ file }) => file),
      "read a schema file with readSchemaSource (test/helpers/schema-source.ts)",
    ).toEqual([]);
  });
});
