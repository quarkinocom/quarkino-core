import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { declaredClientScopes } from "../../src/services/clients/registry.js";
import { defineClientScope } from "../../src/services/clients/define.js";
import { clientScopeInLocale } from "../../src/services/clients/scope-labels.js";

/**
 * Every client scope has a name and a description in every language (#221),
 * as every capability has a name: messages of the unit that declares it, whose
 * English is the scope's own words. A scope cannot be added without them.
 */

const PERSIAN = /[\u0600-\u06FF]/;
const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

describe("the client scopes, each by name", () => {
  it(
    "every composed scope has its name and description in English and in Persian",
    inFirstParty(() => {
      const scopes = declaredClientScopes();
      expect(scopes.length, "no scopes composed").toBeGreaterThan(0);
      const wrong = scopes.flatMap((scope) => {
        const words = clientScopeInLocale(scope, "fa");
        const problems: string[] = [];
        for (const [key, literal] of [
          [words.labelKey, scope.label],
          [words.descriptionKey, scope.description],
        ] as const) {
          if (key === null) problems.push(`${scope.key}: a word has no message`);
          else if (resolveMessage(key, "en", { fallback: "" }) !== literal)
            problems.push(`${key}: the English is not the scope's own`);
          else if (!PERSIAN.test(resolveMessage(key, "fa", { fallback: "" })))
            problems.push(`${key}: no Persian`);
        }
        return problems;
      });
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "a scope its unit names nothing for answers its own words, with the keys null",
    inFirstParty(() => {
      const scope = defineClientScope({
        key: "elsewhere:do",
        label: "Do a thing",
        description: "It does a thing.",
      });
      expect(clientScopeInLocale(scope, "fa")).toEqual({
        key: "elsewhere:do",
        label: "Do a thing",
        labelKey: null,
        description: "It does a thing.",
        descriptionKey: null,
      });
    }),
  );
});
