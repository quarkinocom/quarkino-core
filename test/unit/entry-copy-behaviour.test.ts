import { describe, expect, it } from "vitest";
import {
  ENTRY_COPY_BEHAVIOUR,
  POLYMORPHIC_COPY_BEHAVIOUR,
  entryCopyBehaviour,
  modelsPointingAtEntry,
} from "../../src/services/content/duplicate/model-copy.js";
import { COPY_BEHAVIOUR } from "../../src/services/content/layout/copy-behaviour.js";
import {
  COPY_CONCERNS,
  DEFAULT_COPY_SCOPE,
  TRANSLATION_COPY_SCOPE,
  resolveCopyScope,
} from "../../src/services/content/duplicate/scope.js";
import { SCHEMA_DIR } from "../../src/data/models/schema-source.js";

/**
 * Every model that hangs off an entry has said what a copy does with it
 * (M45 T45.1a, T45.1b AC7-AC8, D45.2).
 *
 * The Quark precedent's copier delegates to ten hardcoded private methods, one
 * per feature, and the eleventh feature is simply absent from every duplicate —
 * no error, no failing test, and a copy that looks finished. This is the
 * assertion that makes that impossible here: the set is read out of
 * `prisma/schema/`, so a milestone adding a relation to `Entry` is named
 * by a failure rather than trusted to remember.
 */
describe("entry copy behaviour", () => {
  const models = modelsPointingAtEntry(SCHEMA_DIR);

  it("finds the models pointing at Entry, from the schema rather than a restated list", () => {
    expect(models.length).toBeGreaterThan(5);
    expect(models).toContain("EntryBlock");
    expect(models).toContain("EntryRow");
    // The back-relation side holds no column, which is what keeps `User` — whose
    // only link is `entriesAuthored` — out of a set about entry-OWNED rows.
    expect(models).not.toContain("User");
  });

  it("declares a copy behaviour for every one of them", () => {
    const undeclared = models.filter((model) => entryCopyBehaviour(model) === undefined);
    expect(
      undeclared,
      "These models point at `entries` and have not said what a duplicate does " +
        "with them. Declare each in the file of the milestone that OWNS the " +
        "model — `services/content/duplicate/model-copy.ts` for the entry's own " +
        "rows, `services/content/layout/copy-behaviour.ts` for M46's. A model " +
        "missing from both is a model a duplicated entry silently loses.",
    ).toEqual([]);
  });

  it("declares nothing twice, so two files can never answer differently", () => {
    const layout = new Set(Object.keys(COPY_BEHAVIOUR));
    const overlap = Object.keys(ENTRY_COPY_BEHAVIOUR).filter((model) => layout.has(model));
    expect(overlap).toEqual([]);
  });

  it("declares nothing outside the schema except the documented polymorphic set", () => {
    const known = new Set(models);
    const strays = Object.keys(ENTRY_COPY_BEHAVIOUR).filter((model) => !known.has(model));
    expect(strays).toEqual([]);
    // These reach an entry without a foreign key to it, so the scan cannot see
    // them and they are listed apart on purpose. The list is pinned by NAME
    // rather than by count: a model added here is a decision somebody made, and
    // it should have to be made in this file too.
    expect(Object.keys(POLYMORPHIC_COPY_BEHAVIOUR).sort()).toEqual([
      "Attachment",
      "EntryFieldClaim",
      // M44 T44.3a — a typed edge from a person to anything, addressed by
      // `(targetType, targetId)`.
      "UserRelation",
    ]);
  });

  it("every declaration carries a reason and an ordering", () => {
    for (const [model, definition] of Object.entries({
      ...ENTRY_COPY_BEHAVIOUR,
      ...POLYMORPHIC_COPY_BEHAVIOUR,
    })) {
      expect(definition.reason.length, `${model} must say why`).toBeGreaterThan(20);
      expect(["clone", "share", "skip"]).toContain(definition.copy);
      expect([...models, "Entry", "EntrySpec"], `${model}.via must name a real parent`).toContain(
        definition.via,
      );
    }
  });

  it("reads M46's answers rather than restating them", () => {
    // The delegation is the point: M46 owns its models, and its own test refuses
    // a declaration for anything outside its range.
    expect(entryCopyBehaviour("EntryRow")).toBe(COPY_BEHAVIOUR.EntryRow);
    expect(entryCopyBehaviour("LayoutTemplate")?.copy).toBe("share");
  });

  it("answers `undefined` for a model nobody has declared", () => {
    expect(entryCopyBehaviour("SomeModelNobodyWrote")).toBeUndefined();
  });
});

/**
 * The copy scope (T45.1a).
 *
 * The defaults matter more than the mechanism: an unnamed concern must take its
 * default, never "off". A scope that silently excluded what the caller did not
 * mention is the same silent-loss failure the registry above exists to stop,
 * one layer up.
 */
describe("copy scope", () => {
  it("fills an unnamed concern from the defaults, never from absence", () => {
    const scope = resolveCopyScope({ prices: false });
    expect(scope.prices).toBe(false);
    for (const concern of COPY_CONCERNS) {
      if (concern !== "prices") expect(scope[concern], concern).toBe(true);
    }
  });

  it("carries everything by default, children included (D45.2)", () => {
    expect(resolveCopyScope()).toEqual(DEFAULT_COPY_SCOPE);
    expect(DEFAULT_COPY_SCOPE.children).toBe(true);
  });

  it("gives translation a scope of its own that stops at the entry (T45.1c)", () => {
    expect(TRANSLATION_COPY_SCOPE.children).toBe(false);
    expect(TRANSLATION_COPY_SCOPE.blocks).toBe(true);
    expect(TRANSLATION_COPY_SCOPE.specs).toBe(true);
  });

  it("ignores a value that is not a boolean rather than coercing it", () => {
    const scope = resolveCopyScope({ blocks: undefined });
    expect(scope.blocks).toBe(true);
  });
});
