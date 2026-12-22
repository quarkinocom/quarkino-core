import { describe, expect, it } from "vitest";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { variableLabelKey } from "../../src/services/notifications/events/variable-meta.js";
import { VARIABLE_EXAMPLES } from "../../src/services/notifications/events/variable-examples.js";
import { firstPartyI18n } from "../helpers/composition.js";

/**
 * Every template variable an event declares has a label in every language
 * (#155), so an operator picking `{{orderNumber}}` from the list is never shown
 * a bare key. A new event that declares a new variable fails here until its
 * catalogue entry is written.
 */
interface Declared {
  key: string;
  variables: readonly string[];
}

const declared = () =>
  firstPartyComposition()
    .slot<Declared>("notificationEvents")
    .entries.flatMap((event) => event.variables.map((name) => ({ event: event.key, name })));

describe("notification variable labels (#155)", () => {
  it("🔴 #155: every declared variable has an English and a Persian label", async () => {
    const i18n = await firstPartyI18n();
    const missing: string[] = [];
    for (const locale of ["en", "fa"]) {
      const messages = i18n.messages(locale);
      for (const { event, name } of declared()) {
        const value = messages[variableLabelKey(name)];
        if (typeof value !== "string" || value.trim() === "") {
          missing.push(`${locale}: ${variableLabelKey(name)} (declared by ${event})`);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it("an example belongs to a variable some event declares", () => {
    const names = new Set(declared().map((entry) => entry.name));
    expect(Object.keys(VARIABLE_EXAMPLES).filter((name) => !names.has(name))).toEqual([]);
  });
});
