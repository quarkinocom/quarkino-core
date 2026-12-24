import { describe, expect, it } from "vitest";
import { NothingComposedError, runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import { selectModules } from "../../src/modules/selection.js";
import { helpdeskRequesterErased } from "../../src/services/helpdesk/lifecycle/erasure.js";
import {
  accountErasureSteps,
  defineAccountErasureStep,
} from "../../src/services/privacy/erasure-steps.js";

/**
 * The steps an account's erasure runs beyond the personal-data map (#182 C12):
 * held to their shape where they are defined, and read from every unit the
 * process KNOWS, since a module that is off still holds the person's rows.
 */

const run = () => Promise.resolve();
const bare = defineModule({
  id: "erasure_step_probe",
  label: "Erasure step probe",
  description: "Declares nothing, so a composition can leave the helpdesk out.",
});

// Read before anything is composed in this file.
const unComposed = (() => {
  try {
    return { steps: accountErasureSteps() };
  } catch (error) {
    return { error };
  }
})();

describe("account erasure steps", () => {
  it("refuses a step with a malformed key, no description or nothing to run", () => {
    const step = { key: "probe.rows", description: "Closes.", run };
    expect(defineAccountErasureStep(step)).toEqual(step);
    expect(() => defineAccountErasureStep({ ...step, key: "rows" })).toThrow(/<unit>.<name>/);
    expect(() => defineAccountErasureStep({ ...step, key: "Probe.Rows" })).toThrow(
      /<unit>.<name>/,
    );
    expect(() => defineAccountErasureStep({ ...step, description: " " })).toThrow(
      /no description/,
    );
    expect(() =>
      // @ts-expect-error — intentionally a step with nothing to run
      defineAccountErasureStep({ key: "probe.rows", description: "Closes." }),
    ).toThrow(/nothing to run/);
  });

  it("refuses a read where nothing is composed, by name", () => {
    expect(unComposed).toEqual({ error: expect.any(NothingComposedError) });
    expect((unComposed as { error: Error }).error.message).toContain('"accountErasureSteps"');
  });

  it("runs every known unit's step, enabled or not", () => {
    // A composition whose process knows the opt-in helpdesk, with it off.
    const knowing = composeSelection(selectModules([bare]), undefined);
    expect(runInComposition(knowing, accountErasureSteps)).toEqual([helpdeskRequesterErased]);
    // The same units with nothing else known: the helpdesk's step is nowhere.
    const blind = composeUnits(selectModules([bare]).units);
    expect(runInComposition(blind, accountErasureSteps)).toEqual([]);
  });

  it("refuses two steps under one key", () => {
    const twice = defineModule({
      id: "erasure_twice",
      label: "Twice",
      description: "Declares one key twice.",
      contributes: {
        accountErasureSteps: [
          { key: "erasure_twice.rows", description: "One.", run },
          { key: "erasure_twice.rows", description: "Two.", run },
        ],
      },
    });
    expect(() => composeUnits(selectModules([twice]).units)).toThrow(/erasure_twice\.rows/);
  });
});
