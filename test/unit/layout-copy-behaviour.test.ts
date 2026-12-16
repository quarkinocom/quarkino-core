import { describe, expect, it } from "vitest";
import {
  COPY_BEHAVIOUR,
  copyBehaviour,
  modelsAddedByM46,
} from "../../src/services/content/layout/copy-behaviour.js";
import { SCHEMA_DIR } from "../../src/data/models/schema-source.js";

/**
 * Every model M46 adds has declared what a copy does with it (D46.3,
 * T46.1a AC9, T46.2a AC11).
 *
 * This is the assertion that makes the M45/M46 ordering safe without the two
 * sessions coordinating. M45's duplicator reads these declarations instead of
 * carrying a `switch` over model names — and a `switch` is precisely what goes
 * stale when a later milestone adds a ninth model, because nothing fails.
 */
describe("layout copy behaviour", () => {
  const models = modelsAddedByM46(SCHEMA_DIR);

  it("finds the models M46 added, from the schema rather than from a restated list", () => {
    expect(models.length).toBeGreaterThan(0);
    expect(models).toContain("EntryRow");
    expect(models).toContain("EntryColumn");
  });

  it("declares a copy behaviour for every one of them", () => {
    const undeclared = models.filter((model) => copyBehaviour(model) === undefined);
    expect(
      undeclared,
      "M46 adds these models and has not said what a copy does with them. " +
        "Declare each in src/services/content/layout/copy-behaviour.ts — M45's " +
        "duplicator reads that file, and a model missing from it is a model a " +
        "duplicated page silently loses.",
    ).toEqual([]);
  });

  it("declares nothing that is not M46's, so the registry cannot drift into a general one", () => {
    const strays = Object.keys(COPY_BEHAVIOUR).filter((model) => !models.includes(model));
    expect(strays).toEqual([]);
  });

  it("every declaration carries a reason and an ordering", () => {
    for (const [model, definition] of Object.entries(COPY_BEHAVIOUR)) {
      expect(definition.reason.length, `${model} must say why`).toBeGreaterThan(20);
      expect(["clone", "share", "skip"]).toContain(definition.copy);
      // `via` names the parent whose copy drags this one along, so a duplicator
      // derives the ORDER rather than hard-coding one this milestone can break.
      if (definition.via !== null) {
        expect([...models, "Entry"], `${model}.via must name a real parent`).toContain(
          definition.via,
        );
      }
    }
  });

  it("fails loudly when the schema banners that bound M46's range are gone", () => {
    expect(() => modelsAddedByM46("prisma/migrations/migration_lock.toml")).toThrowError(
      /BEGIN\/END banners/,
    );
  });
});
