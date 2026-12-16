import { describe, expect, it } from "vitest";
import { NothingComposedError, runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import { selectModules } from "../../src/modules/selection.js";
import { documentRendersRemoved } from "../../src/services/invoice/render.service.js";
import {
  defineErasureDischargeStep,
  erasureDischargeSteps,
} from "../../src/services/privacy/discharge-steps.js";

/**
 * The steps a postponed erasure runs before a document goes (B8): held to their
 * shape where they are defined, and read from every unit the process KNOWS,
 * since a module that is off still has its files.
 */

const run = () => Promise.resolve();
const bare = defineModule({
  id: "discharge_probe",
  label: "Discharge probe",
  description: "Declares nothing, so a composition can leave commerce out.",
});

// Read before anything is composed in this file.
const unComposed = (() => {
  try {
    return { steps: erasureDischargeSteps() };
  } catch (error) {
    return { error };
  }
})();

describe("erasure discharge steps", () => {
  it("refuses a step with a malformed key, no description or nothing to run", () => {
    const step = { key: "probe.files", description: "Removes.", run };
    expect(defineErasureDischargeStep(step)).toEqual(step);
    expect(() => defineErasureDischargeStep({ ...step, key: "files" })).toThrow(/<unit>.<name>/);
    expect(() => defineErasureDischargeStep({ ...step, description: " " })).toThrow(
      /no description/,
    );
    expect(() =>
      // @ts-expect-error — intentionally a step with nothing to run
      defineErasureDischargeStep({ key: "probe.files", description: "Removes." }),
    ).toThrow(/nothing to run/);
  });

  it("refuses a read where nothing is composed, by name", () => {
    expect(unComposed).toEqual({ error: expect.any(NothingComposedError) });
    expect((unComposed as { error: Error }).error.message).toContain('"erasureDischargeSteps"');
  });

  it("runs every known unit's step, enabled or not", () => {
    // A composition whose process knows commerce, with commerce off.
    const knowing = composeSelection(selectModules([bare]), undefined);
    expect(runInComposition(knowing, erasureDischargeSteps)).toEqual([documentRendersRemoved]);
    // The same units with nothing else known: commerce's step is nowhere.
    const blind = composeUnits(selectModules([bare]).units);
    expect(runInComposition(blind, erasureDischargeSteps)).toEqual([]);
  });

  it("is composed as commerce's, and refuses a step built by hand without its rules", () => {
    const all = composeUnits(selectModules("all").units);
    expect(all.slot("erasureDischargeSteps").owned).toEqual([
      { owner: "commerce", entry: documentRendersRemoved },
    ]);
    const handmade = defineModule({
      id: "discharge_handmade",
      label: "Handmade",
      description: "Contributes a step with no run.",
      contributes: {
        erasureDischargeSteps: [{ key: "discharge_handmade.files", description: "d" } as never],
      },
    });
    expect(() => composeUnits(selectModules([handmade]).units)).toThrow(
      /"discharge_handmade" contributes "discharge_handmade.files" to erasureDischargeSteps, which its registry refuses: .*nothing to run/,
    );
  });
});
