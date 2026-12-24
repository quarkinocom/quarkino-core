import { describe, expect, it } from "vitest";
import { composedEntries, runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { defineCatalogue } from "../../src/i18n/catalogue.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import { bulkActionLabel } from "../../src/services/admin-bulk/labels.js";
import type { BulkActionDefinition } from "../../src/services/admin-bulk/types.js";

/**
 * Every bulk action the core declares is named in English and in Persian
 * (F-588, #20 D14, D-012 G), and a module's own action is named from its own
 * catalogue.
 */

const PERSIAN = /[\u0600-\u06FF]/;

describe("the bulk actions, each by name", () => {
  it("every composed action has a message, Persian in fa", () => {
    runInComposition(firstPartyComposition(), () => {
      const actions = composedEntries<BulkActionDefinition>("bulkActions", []);
      expect(actions.length, "no bulk actions composed").toBeGreaterThan(20);
      const wrong = actions
        .filter((def) => {
          const fa = bulkActionLabel(def, "fa");
          return fa.labelKey === null || !PERSIAN.test(fa.label);
        })
        .map((def) => `${def.resource}:${def.action}`);
      expect(wrong).toEqual([]);
    });
  });

  it("a module's own action is named from the module's own catalogue", () => {
    const probe = defineModule({
      id: "probe_bulk",
      label: "Probe bulk",
      description: "Names one bulk action in its own catalogue.",
      dependsOn: [],
      contributes: {
        messages: [
          defineCatalogue({
            unit: "probe_bulk",
            locale: "en",
            messages: { "probe_bulk.bulk.archive": "Archive" },
          }),
          defineCatalogue({
            unit: "probe_bulk",
            locale: "fa",
            messages: { "probe_bulk.bulk.archive": "بایگانی" },
          }),
        ],
      },
    });
    runInComposition(composeUnits(selectModules(["content", probe]).units), () => {
      const own = { resource: "probes", action: "archive", label: "Archive" };
      expect(bulkActionLabel({ ...own, labelKey: "probe_bulk.bulk.archive" }, "fa")).toEqual({
        label: "بایگانی",
        labelKey: "probe_bulk.bulk.archive",
      });
      expect(bulkActionLabel(own, "fa")).toEqual({ label: "Archive", labelKey: null });
    });
  });
});
