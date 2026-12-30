import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { movementKindMeaning, withReasonLabel } from "../../src/services/inventory/labels.js";
import { MOVEMENT_KINDS } from "../../src/services/inventory/movement-kinds.js";
import { STOCK_REASONS } from "../../src/services/inventory/reason-registry.js";
import { listPaymentProviders } from "../../src/services/payments/providers/registry.js";

/**
 * The registries of #1474 (backlog) that were still English: what a kind of
 * stock movement means, the shipped stock reasons, and the payment providers.
 */
const PERSIAN = /[\u0600-\u06FF]/;
const inUnits = (check: () => void) => runInComposition(firstPartyComposition(), check);

describe("the stock vocabulary and the payment providers, in the reader's language", () => {
  it("every kind of movement says what it means in both languages", () =>
    inUnits(() => {
      for (const kind of MOVEMENT_KINDS) {
        const { label, labelKey, meaning, meaningKey } = movementKindMeaning(kind, "fa");
        for (const [text, key] of [
          [label, labelKey],
          [meaning, meaningKey],
        ] as const) {
          expect(text, kind.key).toMatch(PERSIAN);
          expect(resolveMessage(key, "en", { fallback: "" }), kind.key).not.toBe("");
        }
      }
    }));

  it("every shipped reason has its English name as the code writes it, and a Persian one", () =>
    inUnits(() => {
      for (const reason of STOCK_REASONS) {
        const row = { key: reason.key, name: reason.name };
        expect(withReasonLabel(row, "en"), reason.key).toMatchObject({
          label: reason.name,
          labelKey: `inventory.reason_label.${reason.key}`,
        });
        expect(withReasonLabel(row, "fa").label, reason.key).toMatch(PERSIAN);
      }
    }));

  it("a reason the operator renamed or added is their own word in every language", () =>
    inUnits(() => {
      for (const row of [
        { key: "sale", name: "Went out" },
        { key: "water_damage", name: "Water damage" },
      ]) {
        expect(withReasonLabel(row, "fa")).toEqual({ ...row, label: row.name, labelKey: null });
      }
    }));

  it("every payment provider the core ships is named in both languages", () =>
    inUnits(() => {
      const providers = listPaymentProviders();
      expect(providers.length).toBeGreaterThan(10);
      for (const provider of providers) {
        const labelKey = provider.labelKey ?? `payment.provider.${provider.key}`;
        expect(resolveMessage(labelKey, "en", { fallback: "" }), provider.key).not.toBe("");
        expect(resolveMessage(labelKey, "fa", { fallback: "" }), provider.key).toMatch(PERSIAN);
      }
    }));
});
