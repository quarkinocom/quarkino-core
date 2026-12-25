import { describe, expect, it } from "vitest";
import { NothingComposedError, runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  defineOrganizationDeleteStep,
  organizationDeleteSteps,
} from "../../src/services/organization/delete-steps.js";
import { shortLinkKeysKept } from "../../src/services/seo/short-link.service.js";
import { helpdeskFilesRemoved } from "../../src/services/helpdesk/lifecycle/organization-delete.js";

/**
 * The steps an organisation's delete runs (M76 T76.2): held to their shape
 * where they are defined, and read from every unit the process KNOWS, since a
 * module that is off still has the rows that cascade.
 */

const run = () => Promise.resolve();
const bare = defineModule({
  id: "steps_probe",
  label: "Steps probe",
  description: "Declares nothing, so a composition can leave content out.",
});

// Read before anything is composed in this file.
const unComposed = (() => {
  try {
    return { steps: organizationDeleteSteps() };
  } catch (error) {
    return { error };
  }
})();

describe("organisation delete steps", () => {
  it("refuses a step with a malformed key, no description or nothing to run", () => {
    const step = { key: "probe.kept", description: "Keeps.", run };
    expect(defineOrganizationDeleteStep(step)).toEqual(step);
    expect(() => defineOrganizationDeleteStep({ ...step, key: "kept" })).toThrow(/<unit>.<name>/);
    expect(() => defineOrganizationDeleteStep({ ...step, description: " " })).toThrow(
      /no description/,
    );
    expect(() =>
      // @ts-expect-error — intentionally a step with nothing to run
      defineOrganizationDeleteStep({ key: "probe.kept", description: "Keeps." }),
    ).toThrow(/nothing to run/);
  });

  it("refuses a read where nothing is composed, by name", () => {
    expect(unComposed).toEqual({ error: expect.any(NothingComposedError) });
    expect((unComposed as { error: Error }).error.message).toContain('"organizationDeleteSteps"');
  });

  it("runs every known unit's step, enabled or not", () => {
    // A composition whose process knows content and the helpdesk, with both off.
    const knowing = composeSelection(selectModules([bare]), undefined);
    expect(runInComposition(knowing, organizationDeleteSteps)).toEqual([
      shortLinkKeysKept,
      helpdeskFilesRemoved,
    ]);
    // The same units with nothing else known: their steps are nowhere.
    const blind = composeUnits(selectModules([bare]).units);
    expect(runInComposition(blind, organizationDeleteSteps)).toEqual([]);
  });

  it("is composed as content's, and refuses a step built by hand without its rules", () => {
    const all = composeUnits(selectModules(["content"]).units);
    expect(all.slot("organizationDeleteSteps").owned).toEqual([
      { owner: "content", entry: shortLinkKeysKept },
    ]);
    const handmade = defineModule({
      id: "steps_handmade",
      label: "Handmade",
      description: "Contributes a step with no run.",
      contributes: {
        organizationDeleteSteps: [{ key: "steps_handmade.kept", description: "d" } as never],
      },
    });
    expect(() => composeUnits(selectModules([handmade]).units)).toThrow(
      /"steps_handmade" contributes "steps_handmade.kept" to organizationDeleteSteps, which its registry refuses: .*nothing to run/,
    );
  });
});
