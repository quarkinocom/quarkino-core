import { afterEach, describe, expect, it } from "vitest";
import {
  baseMessage,
  baseMessageFor,
  installMessageOverrides,
  installedMessageOverrides,
  keyExists,
  parentLocale,
  registerCatalog,
  resolveMessage,
} from "../../src/i18n/message-catalog.js";
import {
  digestOf,
  overrideProblem,
  overrideState,
  placeholdersOf,
} from "../../src/services/i18n/message-override-rules.js";
import { addLocaleForTests, removeLocaleForTests } from "../../src/i18n/locales.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * The lookup with overrides, and the rules an override is held to (#20 D14,
 * ADR D-012 B, C and E). Pure: the snapshot is installed by hand here, as the
 * runtime installs it from the rows.
 */

const BLANK = "message_override.blank";
const TOO_LONG = "message_override.too_long";

const snapshot = (entries: Record<string, Record<string, string>>) =>
  new Map(Object.entries(entries).map(([locale, keys]) => [locale, new Map(Object.entries(keys))]));

afterEach(() => installMessageOverrides(new Map()));

describe("resolveMessage with overrides (D-012 B, E)", () => {
  it("an override wins over the base in its locale, and only there", () => {
    installMessageOverrides(snapshot({ fa: { [BLANK]: "بنویسید." } }));
    expect(resolveMessage(BLANK, "fa")).toBe("بنویسید.");
    expect(resolveMessage(BLANK, "en")).toBe(baseMessage("en", BLANK));
  });

  it("an en override answers wherever a locale falls back to en, and the pseudo-locale pseudoizes it", () => {
    installMessageOverrides(snapshot({ en: { [BLANK]: "Write it." } }));
    expect(resolveMessage(BLANK, "zz")).toBe("Write it.");
    expect(resolveMessage(BLANK, "en-XA")).toBe("[!!Ŵříťé íť.!!]");
    // A locale's own base still wins over the en override: the chain is per locale.
    expect(resolveMessage(BLANK, "fa")).toBe(baseMessage("fa", BLANK));
  });

  it("the override is interpolated like the base, and a fallback or the key answers beneath everything", () => {
    installMessageOverrides(snapshot({ fa: { [TOO_LONG]: "سقف: {max}" } }));
    expect(resolveMessage(TOO_LONG, "fa", { params: { max: 9 } })).toBe("سقف: 9");
    expect(resolveMessage("nothing.here", "fa", { fallback: "Plain." })).toBe("Plain.");
    expect(resolveMessage("nothing.here", "fa")).toBe("nothing.here");
  });

  it("the parity and liveness tooling reads the base: an override adds no key and hides none", () => {
    installMessageOverrides(snapshot({ fa: { "made.up": "x" } }));
    expect(keyExists("made.up", "fa")).toBe(false);
    expect(baseMessage("fa", BLANK)).not.toBe(undefined);
  });

  it("an empty snapshot is the base everywhere", () => {
    installMessageOverrides(snapshot({ fa: { [BLANK]: "x" } }));
    installMessageOverrides(new Map());
    expect(installedMessageOverrides().size).toBe(0);
    expect(resolveMessage(BLANK, "fa")).toBe(baseMessage("fa", BLANK));
  });
});

describe("the regional parent (D-012 B, RFC 4647 lookup)", () => {
  it("truncates the last subtag, and a single-letter one left at the end with it", () => {
    expect(parentLocale("pt-br")).toBe("pt");
    expect(parentLocale("zh-hant-tw")).toBe("zh-hant");
    expect(parentLocale("zh-hant-x-a")).toBe("zh-hant");
    expect(parentLocale("fa")).toBeUndefined();
  });

  it("a regional locale with no message of its own answers in its parent's before English, an override of the parent included", () => {
    registerCatalog("pt", { [BLANK]: "Escreva algo." });
    expect(resolveMessage(BLANK, "pt-br")).toBe("Escreva algo.");
    expect(baseMessageFor("pt-br", BLANK)).toBe("Escreva algo.");
    installMessageOverrides(snapshot({ pt: { [BLANK]: "Escreva." } }));
    expect(resolveMessage(BLANK, "pt-br")).toBe("Escreva.");
    // The region's own word, when it has one, is first.
    registerCatalog("pt-br", { [BLANK]: "Digite algo." });
    expect(resolveMessage(BLANK, "pt-br")).toBe("Digite algo.");
  });
});

describe("the rules an override is held to (D-012 C)", () => {
  it("placeholders are the set of `{name}` tokens, by interpolate's rule", () => {
    expect(placeholdersOf("{b} and {a}, then {a} again; {not-a-name}")).toEqual(["a", "b"]);
    expect(placeholdersOf("none")).toEqual([]);
  });

  it("refuses an unknown locale or key, a blank, a long or a markup-bearing text, and a different placeholder set", () => {
    expect(overrideProblem("xx", BLANK, "x")?.messageKey).toBe("message_override.unknown_locale");
    expect(overrideProblem("fa", "nothing.here", "x")?.messageKey).toBe(
      "message_override.unknown_key",
    );
    expect(overrideProblem("fa", BLANK, "")?.messageKey).toBe("message_override.blank");
    expect(overrideProblem("fa", BLANK, "a".repeat(1001))?.messageKey).toBe(
      "message_override.too_long",
    );
    expect(overrideProblem("fa", BLANK, "<i>x</i>")?.messageKey).toBe("message_override.markup");
    expect(overrideProblem("fa", TOO_LONG, "no max")).toEqual({
      messageKey: "message_override.placeholders",
      params: { expected: "max", given: "—" },
    });
    expect(overrideProblem("fa", TOO_LONG, "{max} {max}")).toBeNull();
  });

  it("a translation's own placeholders are allowed: Persian drops the English plural `{noun}`", () => {
    // The Persian base of this key carries {count} and not {noun}; the English
    // carries both. Found by the 5,000-row reload bench, where an override
    // written from the Persian base itself was skipped as invalid.
    const key = "reference.has_incoming";
    expect(placeholdersOf(baseMessage("en", key)!)).toEqual(["count", "noun"]);
    expect(placeholdersOf(baseMessage("fa", key)!)).toEqual(["count"]);
    expect(overrideProblem("fa", key, "{count} ورودی به این ارجاع داده‌اند.")).toBeNull();
    expect(overrideProblem("fa", key, "{count} {noun} ارجاع داده‌اند.")).toBeNull();
    // Neither set: named as the Persian base has it.
    expect(overrideProblem("fa", key, "ارجاع داده‌اند.")).toEqual({
      messageKey: "message_override.placeholders",
      params: { expected: "count", given: "—" },
    });
    // English has no other base to follow.
    expect(overrideProblem("en", key, "Referenced by {count}.")?.messageKey).toBe(
      "message_override.placeholders",
    );
    const row = { locale: "fa", key, message: "{count} ارجاع", baseDigest: "x" };
    expect(overrideState(row)).toBe("outdated");
    expect(overrideState({ ...row, message: "ارجاع" })).toBe("invalid");
  });

  it("a locale known but not enabled is allowed", () => {
    addLocaleForTests({ code: "de", name: "German", nativeName: "Deutsch", direction: "ltr" });
    try {
      expect(overrideProblem("de", BLANK, "Schreib.")).toBeNull();
    } finally {
      removeLocaleForTests("de");
    }
  });

  it("a stored override is overridden, outdated, orphaned or invalid against the catalogues of now", () => {
    const base = baseMessage("fa", TOO_LONG)!;
    const row = {
      locale: "fa",
      key: TOO_LONG,
      message: "حداکثر {max}",
      baseDigest: digestOf(base),
    };
    expect(overrideState(row)).toBe("overridden");
    expect(overrideState({ ...row, baseDigest: digestOf("older") })).toBe("outdated");
    expect(overrideState({ ...row, message: "حداکثر {limit}" })).toBe("invalid");
    expect(overrideState({ ...row, key: "retired.key" })).toBe("orphaned");
    expect(overrideState({ ...row, locale: "xx" })).toBe("orphaned");
  });
});
