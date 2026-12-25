import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { allSpecWords, declaredGroups, groupHeading } from "../../src/services/settings/labels.js";
import { settingSpecs } from "../../src/services/settings/setting-specs.js";
import { securitySettingSpecs } from "../../src/services/security/reference-data.js";
import { opsSettingSpecs } from "../../src/services/notifications/reference-data.js";
import { PROVISIONED_SECRETS } from "../../src/services/settings/secret-settings.js";

/**
 * Every word the settings show has a message (#20 D14, D-012 G).
 *
 * The rule every registry is held to: the key's `en` message is the literal,
 * its `fa` message is Persian. The keys are derived from each spec, so the
 * test runs over every spec the code declares, computed labels included.
 */

const PERSIAN = /[\u0600-\u06FF]/;
const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

function problem(key: string, literal: string): string | null {
  const en = resolveMessage(key, "en", { fallback: "" });
  if (en !== literal) return `${key} is "${en}" in en, the literal is "${literal}"`;
  if (!PERSIAN.test(resolveMessage(key, "fa", { fallback: "" })))
    return `${key} has no Persian message`;
  return null;
}

describe("the settings, each spec", () => {
  it(
    "every spec's label and every SELECT option's label has its message",
    inFirstParty(() => {
      const specs = allSpecWords();
      expect(specs.length, "no specs: the test proves nothing").toBeGreaterThan(150);
      const wrong = specs.flatMap(({ key, words }) =>
        [
          problem(words.labelKey, words.label),
          ...[...words.options.values()].map((o) => problem(o.labelKey, o.label)),
        ]
          .filter((why) => why !== null)
          .map((why) => `${key}: ${why}`),
      );
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every group the code declares has a heading in English and in Persian",
    inFirstParty(() => {
      const wrong = declaredGroups().filter((group) => {
        const en = groupHeading(group, "en");
        return !en.labelKey || en.label === group || !PERSIAN.test(groupHeading(group, "fa").label);
      });
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every list a setting is declared in is held to its words, the security engine's among them (#221)",
    inFirstParty(() => {
      // A setting declared outside the main list reached the panel with its
      // English label: the security group's were never in this test. Each
      // source is named, so a new one has to be added here and to the words.
      const worded = new Set(allSpecWords().map(({ key }) => key));
      const sources = {
        main: settingSpecs(),
        security: securitySettingSpecs(),
        ops: opsSettingSpecs(),
        secrets: PROVISIONED_SECRETS,
      };
      for (const [source, specs] of Object.entries(sources)) {
        expect(specs.length, `${source}: no specs`).toBeGreaterThan(0);
        expect(
          specs.filter((spec) => !worded.has(spec.key)).map((spec) => spec.key),
          source,
        ).toEqual([]);
      }
      expect(securitySettingSpecs().every((spec) => spec.group === "security")).toBe(true);
    }),
  );
});
