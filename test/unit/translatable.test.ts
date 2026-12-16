import { describe, expect, it } from "vitest";
import {
  mergeRecord,
  resolveField,
  resolveOptionLabels,
  type TranslatableField,
} from "../../src/i18n/translatable.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import {
  specKeyTranslatable,
  termTranslatable,
} from "../../src/services/content/content.translatables.js";
import type { TranslatableDefinition } from "../../src/services/i18n/translatable-define.js";
import {
  isTranslatable,
  translatableField,
} from "../../src/services/i18n/translatable-registry.js";
import { validateTranslationValue } from "../../src/services/i18n/translate.service.js";
import { AppError } from "../../src/utils/app-error.js";
import { composeFirstParty } from "../helpers/composition.js";

// The translatable types are the units' (M76 T76.2): this file reads them with no app.
await composeFirstParty();

/**
 * M28 T28.2 — the translatable-field registry + pure resolve/merge/validate
 * helpers. The fallback chain (requested → default → base, never empty) is the
 * attribute-level i18n contract the read mappers all share. Since M76 T76.2
 * (#1318) the registry is the composed `translatables`, and a read path hands
 * `mergeRecord` its own type's fields.
 */

const EN = "en";

describe("resolveField — fallback chain (M28 T28.2)", () => {
  const base = "Shoes";
  const translations = { name: { fa: "کفش", en: "Shoes" } };

  it("returns the requested-locale translation when present", () => {
    expect(resolveField(base, translations, "name", "fa", EN)).toBe("کفش");
  });

  it("falls back to the default locale when the requested is missing", () => {
    expect(resolveField(base, translations, "name", "de", EN)).toBe("Shoes");
  });

  it("falls back to the base column when neither locale is translated", () => {
    expect(resolveField(base, {}, "name", "de", EN)).toBe("Shoes");
  });

  it("treats a blank translation as absent (never returns empty)", () => {
    expect(resolveField(base, { name: { fa: "" } }, "name", "fa", EN)).toBe("Shoes");
  });
});

describe("mergeRecord (M28 T28.2)", () => {
  it("resolves every text field it is handed for the locale, leaving others intact", () => {
    const term = { id: "t1", name: "Shoes", description: "Footwear", slug: "shoes" };
    const merged = mergeRecord(term, { name: { fa: "کفش" } }, termTranslatable.fields, "fa", EN);
    expect(merged).toEqual({ id: "t1", name: "کفش", description: "Footwear", slug: "shoes" });
    // The source object is not mutated.
    expect(term.name).toBe("Shoes");
  });

  it("skips json-labels fields (handled by resolveOptionLabels)", () => {
    const key = { id: "k1", label: "RAM", options: '["new","used"]' };
    const merged = mergeRecord(
      key,
      { label: { fa: "حافظه" } },
      specKeyTranslatable.fields,
      "fa",
      EN,
    );
    expect(merged.label).toBe("حافظه");
    expect(merged.options).toBe('["new","used"]');
  });

  it("returns the base row untouched when handed no fields", () => {
    const row = { id: "x", name: "Whatever" };
    expect(mergeRecord(row, { name: { fa: "هرچه" } }, [], "fa", EN)).toEqual(row);
  });
});

describe("resolveOptionLabels (M28 T28.2)", () => {
  const source = { new: "New", used: "Used" };

  it("localizes labels, keeping the source value keys", () => {
    const out = resolveOptionLabels(
      source,
      { options: { fa: JSON.stringify({ new: "نو", used: "کارکرده" }) } },
      "options",
      "fa",
      EN,
    );
    expect(out).toEqual({ new: "نو", used: "کارکرده" });
  });

  it("falls back to the source label for an untranslated option", () => {
    const out = resolveOptionLabels(
      source,
      { options: { fa: JSON.stringify({ new: "نو" }) } },
      "options",
      "fa",
      EN,
    );
    expect(out).toEqual({ new: "نو", used: "Used" });
  });
});

describe("registry integrity (M28 T28.2)", () => {
  const composed = firstPartyComposition().slot<TranslatableDefinition>("translatables").entries;

  it("Entry has no mapped field (it uses sisterhood, not mapping)", () => {
    expect(isTranslatable("entry", "title")).toBe(false);
  });

  it("every composed type's fields are uniquely named and validly kinded", () => {
    expect(composed.length).toBeGreaterThan(15);
    for (const { type, fields } of composed) {
      const names = fields.map((f) => f.field);
      expect(new Set(names).size, `${type} has duplicate fields`).toBe(names.length);
      for (const f of fields) expect(["text", "json-labels", undefined]).toContain(f.kind);
    }
  });

  it("term name + description are translatable; slug is not", () => {
    expect(isTranslatable("term", "name")).toBe(true);
    expect(isTranslatable("term", "description")).toBe(true);
    expect(isTranslatable("term", "slug")).toBe(false);
  });
});

describe("validateTranslationValue (M28 T28.2)", () => {
  const nameSpec = translatableField("term", "name") as TranslatableField;
  const optionsSpec = translatableField("specKey", "options") as TranslatableField;

  it("accepts a text value within maxLength", () => {
    expect(validateTranslationValue(nameSpec, "کفش")).toBe("کفش");
  });

  it("rejects a text value over maxLength (422)", () => {
    const tooLong = "x".repeat((nameSpec.maxLength ?? 200) + 1);
    expect(() => validateTranslationValue(nameSpec, tooLong)).toThrowError(AppError);
  });

  it("rejects a non-string text value", () => {
    expect(() => validateTranslationValue(nameSpec, { a: "b" } as unknown as string)).toThrowError(
      AppError,
    );
  });

  it("serializes a json-labels map to a JSON string", () => {
    expect(validateTranslationValue(optionsSpec, { new: "نو" })).toBe(
      JSON.stringify({ new: "نو" }),
    );
  });

  it("rejects json-labels that aren't a string→string map", () => {
    expect(() =>
      validateTranslationValue(optionsSpec, { new: 1 } as unknown as Record<string, string>),
    ).toThrowError(AppError);
    expect(() => validateTranslationValue(optionsSpec, "nope")).toThrowError(AppError);
  });
});
