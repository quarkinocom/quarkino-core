import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * What a refused field is told is a message key, never a sentence (#96, F-636).
 *
 * A sentence written at the throw site is answered in English to everybody, and
 * `details.fieldKeys` can only say `validation.invalid` for it: the panel then
 * has nothing to translate. Twenty-six sites did, one at a time, because a
 * plain string passes through the error handler without a word.
 *
 * It reads the two shapes the code uses: an object literal given to
 * `ValidationError`, and an assignment into a map called `errors` or `fields`.
 * A value with a space in it is a sentence; no key has one.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  "src/services/spec/spec-validation.ts":
    "puts the spec's own label, which is the operator's text, before a message made elsewhere: " +
    "the map is keyed by a uuid, so the label is what says which spec it was.",
};

const LITERAL = /(["`])((?:(?!\1)[^\\]|\\.)*)\1/g;

function sentencesIn(source: string): string[] {
  const text = withoutComments(source)
    // A value computed into a key says nothing about the words around it.
    .replace(/\$\{[^{}]*\}/g, "…");
  const found: string[] = [];
  for (const [, body] of text.matchAll(/new ValidationError\(\s*\{([^{}]*)\}/g)) {
    for (const [, , value] of body!.matchAll(LITERAL)) if (/\s/.test(value!)) found.push(value!);
  }
  const assigned =
    /\b(?:errors|fields)(?:\.\w+|\[[^\]]+\])\s*=\s*(["`])((?:(?!\1).)*\s(?:(?!\1).)*)\1/g;
  for (const [, , value] of text.matchAll(assigned)) found.push(value!);
  return found;
}

const files = readdirSync(join(process.cwd(), "src"), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name))
  .filter((file) => !file.includes("/generated/"));

describe("a refused field is told a message key", () => {
  it("sees a sentence in each of the shapes it reads, and none in a key", () => {
    expect(sentencesIn(`throw new ValidationError({ note: "Say why." }, {});`)).toHaveLength(1);
    expect(sentencesIn("new ValidationError({ key: `No such ${key} here.` })")).toHaveLength(1);
    expect(sentencesIn(`errors.start = "Start is wrong.";`)).toHaveLength(1);
    expect(sentencesIn("errors[field.key] = `${label}: no`;")).toHaveLength(1);
    expect(sentencesIn(`new ValidationError({ note: "case.note_required" })`)).toEqual([]);
    expect(sentencesIn(`errors.start = "shipping.time_malformed";`)).toEqual([]);
  });

  it("nowhere in src is one a sentence", () => {
    expect(files.length, "the walk has collapsed").toBeGreaterThan(1000);
    const offending = files.flatMap((file) => {
      const path = relative(process.cwd(), file);
      if (path in EXEMPT) return [];
      return sentencesIn(readFileSync(file, "utf8")).map((said) => `${path}: ${said}`);
    });
    expect(
      offending,
      "Give the field a key of the message catalogue, and its values in `fieldParams`.",
    ).toEqual([]);
  });

  it("every exemption still has one", () => {
    for (const path of Object.keys(EXEMPT)) {
      expect.soft(sentencesIn(readFileSync(path, "utf8")).length, path).toBeGreaterThan(0);
    }
  });
});
