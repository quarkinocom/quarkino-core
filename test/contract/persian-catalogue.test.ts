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

  /**
   * The glossary's "Not" column (`docs/persian-glossary.md`), for the words that
   * are never right. A word that is right elsewhere (کالا, واحد, درخواست) is not
   * here: nobody could write it without an exemption.
   */
  const NEVER: Readonly<Record<string, string>> = {
    اینستنس: "سامانه",
    کوپن: "کد تخفیف",
    گذرواژه: "رمز عبور",
    "بازگشت وجه": "بازپرداخت",
    کیف‌پول: "کیف پول",
    صورتحساب: "صورت‌حساب",
    آدرس: "نشانی",
    "یافت نشد": "پیدا نشد",
  };
  /** Where the English says the thing, the Persian says its word. */
  const PAIRS: readonly (readonly [RegExp, string])[] = [
    [/\binstances?\b/i, "سامانه"],
    [/\bdepartments?\b/i, "دپارتمان"],
  ];
  /** Messages about another thing by the same English word, and which. */
  const ANOTHER_THING: Readonly<Record<string, string>> = {
    "outbound.address_metadata": "a cloud machine's metadata service.",
  };
  /** «نمونه» as a statistical sample. */
  const SAMPLES = ["content_report.content_reading_depth.description"];

  it(
    "says the glossary's word for each thing",
    inFirstParty(() => {
      const wrong: string[] = [];
      const excused = new Set<string>();
      for (const key of catalogKeys("fa")) {
        const persian = baseMessage("fa", key) ?? "";
        const english = baseMessage("en", key) ?? "";
        for (const [word, right] of Object.entries(NEVER)) {
          if (persian.includes(word)) wrong.push(`${key}: «${word}» is «${right}»`);
        }
        if (persian.replaceAll("برای نمونه", "").includes("نمونه")) {
          if (SAMPLES.includes(key)) excused.add(key);
          else wrong.push(`${key}: «نمونه» is «سامانه», but for a sample`);
        }
        for (const [thing, right] of PAIRS) {
          if (!thing.test(english) || persian.includes(right)) continue;
          if (key in ANOTHER_THING) excused.add(key);
          else wrong.push(`${key}: the English says ${thing.source}, the Persian not «${right}»`);
        }
      }
      expect(wrong, "docs/persian-glossary.md has the word for each thing").toEqual([]);
      expect([...excused].sort(), "no longer needs its excuse").toEqual(
        [...Object.keys(ANOTHER_THING), ...SAMPLES].sort(),
      );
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
