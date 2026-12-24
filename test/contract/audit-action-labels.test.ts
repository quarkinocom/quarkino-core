import { describe, expect, it } from "vitest";
import { defineCatalogue } from "../../src/i18n/catalogue.js";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { selectModules } from "../../src/modules/selection.js";
import { declaredAuditActions } from "../../src/services/audit/audit.service.js";
import { defineAuditAction } from "../../src/services/audit/define.js";
import { auditActionLabel } from "../../src/services/audit/labels.js";

/**
 * Every audit action the core declares is named in English, as declared, and
 * in Persian (#20 D14, D-012 G), and a module's own action is named from its
 * own catalogue.
 */

const PERSIAN = /[\u0600-\u06FF]/;

describe("the audit actions, each by name", () => {
  it("every declared action has its English name as declared, and a Persian one", () => {
    runInComposition(firstPartyComposition(), () => {
      const actions = declaredAuditActions();
      expect(actions.length, "no audit actions declared").toBeGreaterThan(300);
      const wrong = actions
        .filter((def) => {
          const en = auditActionLabel(def.key, "en");
          return (
            en.actionLabelKey === null ||
            en.actionLabel !== def.label ||
            !PERSIAN.test(resolveMessage(en.actionLabelKey, "fa", { fallback: "" }))
          );
        })
        .map((def) => def.key);
      expect(wrong).toEqual([]);
    });
  });

  it("a module's own action is named from the module's own catalogue", () => {
    const DONE = defineAuditAction({ key: "probe_audit.thing.done", label: "Thing done" });
    const probe = defineModule({
      id: "probe_audit",
      label: "Probe audit",
      description: "Declares one audit action, named in its own catalogue.",
      dependsOn: [],
      contributes: {
        auditActions: [DONE],
        messages: [
          defineCatalogue({
            unit: "probe_audit",
            locale: "en",
            messages: { "probe_audit_audit.thing.done": "Thing done" },
          }),
          defineCatalogue({
            unit: "probe_audit",
            locale: "fa",
            messages: { "probe_audit_audit.thing.done": "کار انجام شد" },
          }),
        ],
      },
    });
    runInComposition(composeUnits(selectModules(["content", probe]).units), () => {
      expect(auditActionLabel("probe_audit.thing.done", "fa")).toEqual({
        actionLabel: "کار انجام شد",
        actionLabelKey: "probe_audit_audit.thing.done",
      });
    });
  });
});
