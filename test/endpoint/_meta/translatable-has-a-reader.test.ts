import { describe, expect, it } from "vitest";
import { firstPartyComposition } from "../../../src/modules/first-party-units.js";
import type { TranslatableDefinition } from "../../../src/services/i18n/translatable-define.js";
import { readSourceWithoutComments, sourceFiles } from "./org-scope-predicates.js";

/**
 * A translatable field that is stored must be a translatable field that is read
 * (#886).
 *
 * ## The defect this file comes from
 *
 * `PUT /admin/spec-forms/{id}/translations/{locale}` stored a spec form's
 * translated name and description and answered **200**. Nothing read them. The
 * public spec sheet did not carry the form's name in ANY language, so there was
 * not even a base value for the translation to fail to override — the round
 * trip had no return leg at all, and the only evidence the operator's work
 * existed was the row in `translations`.
 *
 * That is not a half-built feature. A write endpoint's 200 is a claim about
 * what the system will now do, and this one was false for a milestone.
 *
 * ## Why the registry could not notice
 *
 * The registry is the single source of truth for what may be translated, and
 * `src/i18n/translatable.ts` states the obligation:
 *
 * > Adding a field to localize is one line in its type's definition
 * > **(+ wiring its read path)**
 *
 * The parenthesis is the whole rule and nothing checked it. Appearing in the
 * registry gets a type a writer, an admin translate UX and a coverage report
 * for free — every half except the one the operator is doing it for.
 *
 * Since M76 T76.2 (#1318) the registry is the kernel's `translatables` slot,
 * which each unit fills with its own types, so the population is read from the
 * first-party composition rather than parsed from one literal: a type a module
 * contributes is in scope the day it lands, in whichever file it is defined.
 */

/**
 * The composed types that store FIELDS, DERIVED from every first-party unit. A
 * type translated as whole rows (content's `entry`) stores nothing in the
 * mapping store, so there is nothing for a reader to read back.
 */
function registeredTypes(): string[] {
  return firstPartyComposition()
    .slot<TranslatableDefinition>("translatables")
    .entries.filter((definition) => definition.fields.length > 0)
    .map((definition) => definition.type);
}

/**
 * The seams a reader goes through, and why a bare grep for the type name is not
 * one of them: an `entityType` in an audit map or a Prisma `include` is not a
 * render. A read is a call to one of these functions, or a query against the
 * translation table itself.
 */
const SEAMS = "(?:loadEntityTranslations|loadOneEntityTranslations|mergeRecord|mergeRecords)";

/**
 * Types something reads, with the file that reads them.
 *
 * Two resolutions matter and both were found by measuring rather than by
 * assuming. A seam is called with a CONSTANT as often as with a literal
 * (`loadEntityTranslations(ENTITY, [id])` in `policy-admin.service.ts`), so
 * single-assignment string constants are resolved per file — without that,
 * `uploadPolicy` reads as unwired and the finding below is one too many. And a
 * translation can be QUERIED rather than rendered: a division's name is searched
 * across every locale in `division.repository.ts`, which is a reader by any
 * honest reading and reaches no seam.
 */
function readersByType(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (type: string, file: string): void =>
    void out.set(type, [...(out.get(type) ?? []), file]);
  for (const file of sourceFiles()) {
    if (file === "src/i18n/translatable.ts") continue;
    const source = readSourceWithoutComments(file);
    const consts = new Map<string, string>();
    for (const m of source.matchAll(/const ([A-Za-z_0-9]+)\s*=\s*"([a-zA-Z]+)"/g)) {
      consts.set(m[1]!, m[2]!);
    }
    for (const m of source.matchAll(
      new RegExp(`${SEAMS}\\(\\s*(?:\\n\\s*)?([A-Za-z_0-9]+|"[a-zA-Z]+")`, "g"),
    )) {
      const arg = m[1]!;
      const type = arg.startsWith('"') ? arg.slice(1, -1) : consts.get(arg);
      if (type) add(type, file);
    }
    if (/prisma\.translation\./.test(source)) {
      for (const m of source.matchAll(/entityType: "([a-zA-Z]+)"/g)) add(m[1]!, `${file} (query)`);
    }
  }
  return out;
}

/**
 * Registered, and read by nothing — measured on 2026-09-19, **seven of them**,
 * filed as #1101.
 *
 * `specForm` was the eighth and is the one #886 reported; it is now read by
 * `hydrateSpecStructure`, which is what took it off this list.
 *
 * Every row is an operator who can translate something and see nothing change.
 * None was fixed where this rule was written, because each needs a different
 * answer to "where should this name appear in the locale the reader asked
 * for". #1101 gave the seven answers, one surface read at a time.
 */
const NO_READER: { type: string; why: string }[] = [
  // Empty since #1101, which answered the seven rows it held: `orderState` got
  // its reader (the customer's state-changed email); the other six left the
  // registry, with their stored rows. A row added here needs an issue too.
];

describe("a translatable field that is stored is a translatable field that is read (#886)", () => {
  const types = registeredTypes();
  const readers = readersByType();
  const declared = new Set(NO_READER.map((row) => row.type));

  it("every registered translatable type has a reader", () => {
    const unread = types.filter((type) => !readers.has(type) && !declared.has(type));
    expect(
      unread,
      "a unit contributes this entity type to `translatables`, so the admin translate UX " +
        "offers it and an operator can store a translation for it — and nothing reads that " +
        "translation back. The write answers 200 and changes nothing anybody can see. Wire a " +
        "reader, or take the type out of its unit's definitions (#886).",
    ).toEqual([]);
  });

  it("holds no declared row that has since been wired", () => {
    const wired = NO_READER.filter((row) => readers.has(row.type));
    expect(
      wired.map((row) => row.type),
      "this type has a reader now — take it out of NO_READER",
    ).toEqual([]);
  });

  it("holds no declared row that is no longer registered", () => {
    const gone = NO_READER.filter((row) => !types.includes(row.type));
    expect(
      gone.map((row) => row.type),
      "this type left `translatables` — take it out of NO_READER",
    ).toEqual([]);
  });

  it("every declared row says why, in a sentence somebody could act on", () => {
    for (const row of NO_READER) expect.soft(row.why.length, row.type).toBeGreaterThan(30);
  });

  it("🔴 is looking at a population that exists, and can tell read from unread", () => {
    // Both halves must be non-trivial: a `registeredTypes()` that parsed nothing
    // and a `readersByType()` that matched everything are each green above.
    // Re-measured by #1101, which took six unread types out of the registry:
    // 17 registered, every one of them read. The floors sit a little under.
    expect(types.length).toBeGreaterThanOrEqual(15);
    expect(types.filter((type) => readers.has(type)).length).toBeGreaterThanOrEqual(15);
    // The reader #1101 wired, found by the same derivation as the others.
    expect(readers.get("orderState")).toContain("src/services/order/workflow/state-label.ts");
    // The type #886 was about, read by the repair that closed it.
    expect(readers.has("specForm")).toBe(true);
    expect(readers.get("specForm")).toContain("src/services/spec/spec-read.service.ts");
    // And a constant-bound argument resolves — without this, uploadPolicy is a
    // false finding and the count above is wrong by one.
    expect(readers.has("uploadPolicy")).toBe(true);
    // A type nothing could ever read is not claimed to be read.
    expect(readers.has("zzzNotAnEntityType")).toBe(false);
  });
});
