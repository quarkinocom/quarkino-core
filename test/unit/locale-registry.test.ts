import { describe, expect, it } from "vitest";
import {
  FALLBACK_LOCALE,
  KERNEL_LOCALES,
  addLocaleForTests,
  defineLocale,
  isKnownLocale,
  isLocaleCode,
  knownLocaleCodes,
  knownLocales,
  localeDirection,
  localeMeta,
  removeLocaleForTests,
  type LocaleMeta,
} from "../../src/i18n/locales.js";

/** M27 T27.1 — the locale registry (metadata + direction); composed since M72 T72.6. */
describe("locale registry", () => {
  it("knows en (ltr) and fa (rtl) with endonyms", () => {
    expect(isKnownLocale("en")).toBe(true);
    expect(isKnownLocale("fa")).toBe(true);
    expect(localeMeta("fa")).toMatchObject({ direction: "rtl", nativeName: "فارسی" });
    expect(localeMeta("en")).toMatchObject({ direction: "ltr", name: "English" });
  });

  it("rejects unknown / malformed codes", () => {
    expect(isKnownLocale("de")).toBe(false);
    expect(isKnownLocale("")).toBe(false);
    expect(isKnownLocale("EN")).toBe(false); // codes are lower-case
    expect(localeMeta("de")).toBeUndefined();
  });

  it("localeDirection defaults ltr for unknown, never throws", () => {
    expect(localeDirection("fa")).toBe("rtl");
    expect(localeDirection("en")).toBe("ltr");
    expect(localeDirection("de")).toBe("ltr");
  });

  it("the fallback locale is always a known locale, and the kernel's", () => {
    expect(isKnownLocale(FALLBACK_LOCALE)).toBe(true);
    expect(knownLocaleCodes()).toContain(FALLBACK_LOCALE);
    expect(KERNEL_LOCALES.map((locale) => locale.code)).toEqual(["en", "fa"]);
    // Nothing composed here: every first-party locale, in the kernel's order.
    expect(knownLocaleCodes()).toEqual(knownLocales().map((locale) => locale.code));
    expect(knownLocaleCodes()).toEqual(["en", "fa"]);
  });

  it("the test seam adds a locale every composition knows, and takes it away", () => {
    addLocaleForTests({ code: "de", name: "German", nativeName: "Deutsch", direction: "ltr" });
    try {
      expect(isKnownLocale("de")).toBe(true);
      expect(knownLocaleCodes()).toEqual(["en", "fa", "de"]);
    } finally {
      removeLocaleForTests("de");
    }
    expect(isKnownLocale("de")).toBe(false);
  });
});

describe("defineLocale (M72 T72.6)", () => {
  const de: LocaleMeta = { code: "de", name: "German", nativeName: "Deutsch", direction: "ltr" };

  it("accepts a language subtag with region or variant subtags, and freezes it", () => {
    expect(defineLocale(de)).toEqual(de);
    expect(Object.isFrozen(defineLocale(de))).toBe(true);
    for (const code of ["de", "pt-br", "zh-hant-tw", "ckb", "es-419"]) {
      expect(isLocaleCode(code), code).toBe(true);
    }
  });

  it("refuses a code the negotiation chain could never ask for", () => {
    for (const code of ["DE", "de-DE", "de_de", "d", "deutsch", "de-", "", "en-XA"]) {
      expect(isLocaleCode(code), code).toBe(false);
      expect(() => defineLocale({ ...de, code }), code).toThrow(/lower-case language subtag/);
    }
  });

  it("refuses a direction that is not ltr or rtl, naming it", () => {
    expect(() => defineLocale({ ...de, direction: "ttb" as never })).toThrow(
      /Locale "de" has the direction "ttb"; it is "ltr" or "rtl"/,
    );
  });

  it("refuses a blank name or endonym, and a field a locale does not have", () => {
    expect(() => defineLocale({ ...de, name: " " })).toThrow(/needs a name/);
    expect(() => defineLocale({ ...de, nativeName: "" })).toThrow(/needs a nativeName/);
    expect(() => defineLocale({ ...de, dir: "ltr" } as never)).toThrow(
      /declares "dir", which a locale does not have/,
    );
  });
});
