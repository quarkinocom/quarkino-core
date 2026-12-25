import { describe, expect, it } from "vitest";
import { baseMessage, catalogKeys } from "../../src/i18n/message-catalog.js";
import { persianProblem, WORDS_THAT_STAY } from "../../src/i18n/persian-text.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";

/**
 * No Persian message is still English (#221). A Persian operator met
 * «باید از نوع integer باشد» and "rules must be an array." in a Persian panel.
 * Every Persian message the composed units carry has Persian in it, and every
 * Latin word in it is a literal, a technical token or one of the few words
 * that stay as they are (`src/i18n/persian-text.ts`).
 */

const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

describe("the Persian catalogue", () => {
  it(
    "every Persian message is Persian: no English sentence, no English word left untranslated",
    inFirstParty(() => {
      const keys = catalogKeys("fa");
      expect(keys.length, "no Persian messages: the test proves nothing").toBeGreaterThan(2000);
      const wrong = keys
        .map((key) => ({ key, why: persianProblem(baseMessage("fa", key) ?? "") }))
        .filter(({ why }) => why !== null)
        .map(({ key, why }) => `${key}: ${why}`);
      expect(wrong).toEqual([]);
    }),
  );

  it("the words that stay are few", () => {
    expect(WORDS_THAT_STAY.size).toBeLessThanOrEqual(10);
  });
});

describe("persianProblem, which the test reads", () => {
  it.each([
    ["rules must be an array.", "no Persian in it"],
    ["باید از نوع integer باشد.", "English left in it: integer"],
    ["برخی فیلدها need your attention.", "English left in it: need, your, attention"],
  ])("refuses %j", (message, why) => {
    expect(persianProblem(message)).toBe(why);
  });

  it.each([
    "باید `true` یا `false` باشد.",
    "«{value}» عدد صحیح نیست.",
    "config.reverseRelations[{i}].key «{key}» یک کلید معتبر نیست.",
    "یک پیوند معتبر وارد کنید که با http:// یا https:// شروع شود.",
    "پیکربندی کانال SMTP فاقد کلید خصوصی VAPID است.",
    "`rules[{index}]` ({type}): {reason}",
    "{reason}",
    "الگوی عنوان (%s یعنی عنوان صفحه)",
  ])("accepts %j", (message) => {
    expect(persianProblem(message)).toBeNull();
  });
});
