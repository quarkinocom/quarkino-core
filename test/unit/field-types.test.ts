import { describe, expect, it } from "vitest";
import { allFieldTypes, getFieldType } from "../../src/services/fields/registry.js";
import { validateFieldValue } from "../../src/services/fields/validate.js";
import { catalogKeys } from "../../src/i18n/message-catalog.js";
import type { FieldSpec, FieldResolution } from "../../src/services/fields/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * The nineteen types, against a corpus (M35 T35.1c).
 *
 * Ported out of four validators. Most of what is asserted here is that the port
 * preserved behaviour — but three cases are deliberately NOT preserved, and
 * those are the ones with the loudest comments: the recorded decisions from
 * `docs/field-registry.md`, each of which refuses something a live surface
 * accepts today.
 */

const spec = (over: Partial<FieldSpec> & { type: string }): FieldSpec => ({
  key: "f",
  label: "F",
  ...over,
});

const resolution = (over: Partial<FieldResolution> = {}): FieldResolution => ({
  assetKinds: new Map(),
  referenceTypes: new Map(),
  ...over,
});

const run = (s: FieldSpec, raw: unknown, res = resolution()) =>
  validateFieldValue(s, raw, { resolution: res });

const value = (s: FieldSpec, raw: unknown, res = resolution()) => {
  const outcome = run(s, raw, res);
  if (!outcome.ok) throw new Error(`expected ${JSON.stringify(raw)} to be accepted`);
  return "omit" in outcome ? undefined : outcome.value;
};

const rejection = (s: FieldSpec, raw: unknown, res = resolution()) => {
  const outcome = run(s, raw, res);
  if (outcome.ok) throw new Error(`expected ${JSON.stringify(raw)} to be refused`);
  return outcome;
};

describe("the simple types keep the behaviour they were ported from", () => {
  it("trims text and honours its bounds", () => {
    const f = spec({ type: "text", config: { minLength: 2, maxLength: 5 } });
    expect(value(f, "  hi  ")).toBe("hi");
    expect(rejection(f, "a").messageKey).toBe("field.text.too_short");
    expect(rejection(f, "abcdef").messageKey).toBe("field.text.too_long");
    // D2: minLength was honoured by content and forms only. Supporting it in
    // all five is additive — nothing that validated before stops validating.
    expect(value(spec({ type: "text" }), "a")).toBe("a");
  });

  it("leaves rich text untrimmed, because the whitespace is the author's", () => {
    expect(value(spec({ type: "richtext" }), " <p>hi</p> ")).toBe(" <p>hi</p> ");
    expect(value(spec({ type: "textarea" }), " hi ")).toBe("hi");
  });

  it("reads a number coercively, or strictly where the definition says so", () => {
    const loose = spec({ type: "number" });
    expect(value(loose, "42")).toBe(42);
    expect(value(loose, 42)).toBe(42);
    expect(rejection(loose, "not a number").messageKey).toBe("field.number.invalid");
    // D1: the spec validator refused a numeric string and said so in a comment.
    // Preserved — as a property of the definition, not of the surface.
    const strict = spec({ type: "number", strictness: "strict" });
    expect(rejection(strict, "42").messageKey).toBe("field.number.must_be_number");
    expect(value(strict, 42)).toBe(42);
  });

  it("honours min and max on a number in every surface (D3)", () => {
    const f = spec({ type: "number", config: { min: 1, max: 10 } });
    expect(rejection(f, 0).messageKey).toBe("field.number.too_small");
    expect(rejection(f, 11).messageKey).toBe("field.number.too_large");
    expect(value(f, 5)).toBe(5);
  });
});

describe("the three decisions from the inventory", () => {
  it("D5 — a ticked HTML checkbox is a YES, not a silent no", () => {
    const f = spec({ type: "boolean" });
    // The bug this replaces: `<input type="checkbox">` with no value attribute
    // posts the string "on" when TICKED, and the form validator asked
    // `raw === true || raw === "true"` — so a ticked box recorded `false`.
    expect(value(f, "on")).toBe(true);
    expect(value(f, "1")).toBe(true);
    expect(value(f, 1)).toBe(true);
    expect(value(f, "true")).toBe(true);
    expect(value(f, true)).toBe(true);
    expect(value(f, "off")).toBe(false);
    expect(value(f, "0")).toBe(false);
    expect(value(f, false)).toBe(false);
  });

  it("D5 — and an unrecognised value is refused, not answered on the sender's behalf", () => {
    expect(rejection(spec({ type: "boolean" }), "maybe").messageKey).toBe("field.boolean.invalid");
    // Absent stays false: an unchecked box and an absent field are
    // indistinguishable on the wire, so there is only one reading available.
    expect(value(spec({ type: "boolean" }), undefined)).toBe(false);
    // Unless the definition says otherwise — a setting may be unset.
    expect(value(spec({ type: "boolean", onEmpty: "null" }), undefined)).toBeNull();
    // A spec key omits it entirely.
    expect(value(spec({ type: "boolean", onEmpty: "omit" }), undefined)).toBeUndefined();
  });

  it("D5 — a strict definition still refuses the string forms", () => {
    // The spec validator's comment: "a checkbox is on or off; true/1 rejected".
    expect(rejection(spec({ type: "boolean", strictness: "strict" }), "true").messageKey).toBe(
      "field.boolean.invalid",
    );
  });

  it("D9 — a date is RFC 3339, and an ambiguous one is refused", () => {
    const f = spec({ type: "date" });
    expect(value(f, "2020-03-04")).toBe("2020-03-04");
    expect(value(f, "2020-03-04T10:30:00Z")).toBe("2020-03-04T10:30:00Z");
    // The form validator used `Date.parse` alone, so this was accepted and
    // stored as typed — and it is the third of April or the fourth of March
    // depending on who reads it.
    expect(rejection(f, "3/4/2020").messageKey).toBe("field.date.invalid");
    expect(rejection(f, "March 3, 2020").messageKey).toBe("field.date.invalid");
  });

  it("D8 — a repeated option is refused, not quietly removed", () => {
    const f = spec({
      type: "multiselect",
      config: { options: [{ value: "a" }, { value: "b" }] },
    });
    expect(value(f, ["a", "b"])).toEqual(["a", "b"]);
    // The spec validator deduplicated silently; JSON Schema's `uniqueItems` is
    // a constraint, and refusing is the same principle the other two fixes rest
    // on. No real control can produce a duplicate anyway.
    const refused = rejection(f, ["a", "a"]);
    expect(refused.messageKey).toBe("field.multiselect.duplicate");
    expect(refused.params).toEqual({ value: "a" });
  });
});

describe("choice, contact and relation types", () => {
  it("accepts only declared options, in one option shape (D7)", () => {
    const f = spec({ type: "select", config: { options: [{ value: "a", label: "A" }] } });
    expect(value(f, "a")).toBe("a");
    expect(rejection(f, "z").messageKey).toBe("field.select.invalid_option");
    // A legacy `string[]` is a definition that was not migrated, not a second
    // format quietly accepted.
    expect(rejection(spec({ type: "select", config: { options: ["a"] } }), "a").messageKey).toBe(
      "field.select.invalid_option",
    );
  });

  it("normalises an email and a phone the way the surfaces it replaces did", () => {
    expect(value(spec({ type: "email" }), " Sara@Example.COM ")).toBe("sara@example.com");
    expect(rejection(spec({ type: "email" }), "nope").messageKey).toBe("field.email.invalid");
    expect(value(spec({ type: "phone" }), "+39 (333) 123-4567")).toBe("+393331234567");
    expect(rejection(spec({ type: "phone" }), "12").messageKey).toBe("field.phone.invalid");
  });

  it("refuses a link that is not somewhere a browser can go (#939)", () => {
    expect(value(spec({ type: "url" }), "https://example.test/a")).toBe("https://example.test/a");
    expect(value(spec({ type: "url" }), "http://example.test")).toBe("http://example.test");

    // 🔴 The rows below the first one are why this field type stopped carrying
    // its own `new URL()` + protocol check and calls the shared validator. The
    // local version refused `javascript:` — the thing its comment named — and
    // accepted every one of the rest. A sabotage that restored it reddened
    // NOTHING until these existed, which is what the gap looked like from
    // inside the suite.
    for (const bad of [
      // the one the local check did catch
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      // mixed case: a scheme comparison has to normalise
      "JaVaScRiPt:alert(1)",
      // NOT here, and the reason is the finding: a tab inside the scheme is
      // STRIPPED, exactly as a browser strips it, and the normalised URL is
      // what gets stored. See the round-trip assertion below.
      // userinfo: renders as a link to `example.test` and goes to the other one
      "https://example.test@evil.example",
      "https://example.test:x@evil.example/path",
      // a path is not an address — the previous implementation agreed, since
      // `new URL("/x")` throws, and the reason is worth pinning
      "/relative",
      "//evil.example",
      // and the length bound the local check never had
      `https://example.test/${"a".repeat(2100)}`,
    ]) {
      expect(rejection(spec({ type: "url" }), bad).messageKey, `url: ${bad.slice(0, 40)}`).toBe(
        "field.url.invalid",
      );
    }

    // 🔴 What is STORED is the string a browser would follow, not the one that
    // was typed. A validator that strips control characters to decide and then
    // stores the raw input has approved one string and kept another — which is
    // the failure `lib/navigable-link.ts` describes, and which this field type
    // would have had if `accept(value)` had been left alone.
    expect(value(spec({ type: "url" }), "ht\ttps://example.test/a")).toBe("https://example.test/a");
    expect(value(spec({ type: "url" }), " https://example.test/b ")).toBe("https://example.test/b");
  });

  it("checks a reference exists and is of the declared type", () => {
    const res = resolution({ referenceTypes: new Map([["e1", "article"]]) });
    expect(value(spec({ type: "reference" }), "e1", res)).toBe("e1");
    expect(rejection(spec({ type: "reference" }), "gone", res).messageKey).toBe(
      "field.reference.not_found",
    );
    const typed = spec({ type: "reference", config: { refContentTypeKey: "product" } });
    expect(rejection(typed, "e1", res).messageKey).toBe("field.reference.wrong_type");
  });

  it("checks the shape of a taxonomy value and leaves membership to the reconciler", () => {
    expect(value(spec({ type: "taxonomy" }), ["t1", "t2"])).toEqual(["t1", "t2"]);
    expect(value(spec({ type: "taxonomy", config: { multiple: false } }), "t1")).toBe("t1");
    expect(
      rejection(spec({ type: "taxonomy", config: { multiple: false } }), ["t1", "t2"]).messageKey,
    ).toBe("field.taxonomy.single_only");
  });
});

describe("media keeps its existence and kind checks (D10)", () => {
  const res = resolution({
    assetKinds: new Map([
      ["a1", "IMAGE"],
      ["v1", "VIDEO"],
    ]),
  });

  it("takes a bare id or an object, and refuses one that does not exist", () => {
    expect(value(spec({ type: "image" }), "a1", res)).toEqual({ assetId: "a1" });
    expect(value(spec({ type: "image" }), { assetId: "a1", alt: "x" }, res)).toEqual({
      assetId: "a1",
      alt: "x",
    });
    expect(rejection(spec({ type: "image" }), "gone", res).messageKey).toBe(
      "field.media.not_found",
    );
  });

  it("refuses a video where an image belongs", () => {
    expect(rejection(spec({ type: "image" }), "v1", res).messageKey).toBe("field.media.wrong_kind");
    expect(value(spec({ type: "video" }), "v1", res)).toEqual({ assetId: "v1" });
  });

  it("reports every bad gallery item at once, keyed by its position", () => {
    const refused = rejection(spec({ type: "gallery" }), ["a1", "gone", "v1"], res);
    // An operator fixing a gallery one save at a time is what the path-keyed
    // map exists to avoid.
    expect(Object.keys(refused.children ?? {})).toEqual(["[1]", "[2]"]);
    expect(refused.children?.["[1]"]?.messageKey).toBe("field.media.not_found");
  });

  it("bounds an album and its item text", () => {
    const f = spec({ type: "album", config: { maxItems: 2 } });
    expect(rejection(f, ["a1", "a1", "a1"], res).messageKey).toBe("field.album.too_many");
    // An album item's shape is a declared field-set since T35.2b, so its title
    // is bounded by the `text` type's own rule and reported under its own path
    // — the same way any other item field would be.
    const long = { assetId: "a1", title: "x".repeat(501) };
    expect(
      rejection(spec({ type: "album" }), [long], res).children?.["[0].title"]?.messageKey,
    ).toBe("field.text.too_long");
    const longCaption = { assetId: "a1", caption: "x".repeat(501) };
    expect(
      rejection(spec({ type: "album" }), [longCaption], res).children?.["[0].caption"]?.messageKey,
    ).toBe("field.text.too_long");
    // The fixed item shape, ported exactly as it stands until T35.2b.
    expect(
      value(spec({ type: "album" }), [{ assetId: "a1", title: "T", caption: "C" }], res),
    ).toEqual([{ assetId: "a1", title: "T", caption: "C" }]);
  });
});

describe("a group validates its children through the engine", () => {
  const f = spec({
    type: "group",
    config: {
      subFields: [
        { key: "question", label: "Q", type: "text", required: true },
        { key: "answer", label: "A", type: "text" },
      ],
    },
  });

  it("validates each item's sub-fields and keeps the shape", () => {
    expect(value(f, [{ question: "why", answer: "because" }])).toEqual([
      { question: "why", answer: "because" },
    ]);
  });

  it("names the failing sub-field by its path, for every item", () => {
    const refused = rejection(f, [{ answer: "a" }, { question: "ok" }]);
    expect(refused.children?.["[0].question"]?.messageKey).toBe("field.required");
    expect(Object.keys(refused.children ?? {})).toEqual(["[0].question"]);
  });

  it("allows two levels of nesting, and refuses the third", () => {
    // A group, and one group inside it — the cap the content engine has always
    // enforced. The third level is where it bites.
    const deep = { key: "deep", label: "D", type: "group", config: { subFields: [] } };
    const mid = { key: "mid", label: "M", type: "group", config: { subFields: [deep] } };
    const twoLevels = spec({ type: "group", config: { subFields: [mid] } });

    // The unfilled inner group writes `null`, as every non-required empty field
    // does — the content engine fills its declared keys the same way.
    expect(value(twoLevels, [{ mid: [{}] }])).toEqual([{ mid: [{ deep: null }] }]);

    const refused = rejection(twoLevels, [{ mid: [{ deep: [{}] }] }]);
    // The full route to the failing value, not merely the group that contained
    // it: a nested group reports its own paths and the parent prefixes them.
    expect(refused.children?.["[0].mid[0].deep"]?.messageKey).toBe("field.group.too_deep");
  });
});

describe("every refusal names a message key that exists", () => {
  it("in both catalogs", () => {
    const en = new Set(catalogKeys("en"));
    const fa = new Set(catalogKeys("fa"));
    // Collected by exercising every type with something it will refuse, so the
    // list cannot drift from what the code actually emits.
    const emitted = new Set<string>(["field.required", "field.unknown_type"]);
    for (const type of allFieldTypes()) {
      for (const raw of [" nonsense", ["x"], { nope: true }, -1e9]) {
        const outcome = run(spec({ type: type.key }), raw);
        if (!outcome.ok) {
          emitted.add(outcome.messageKey);
          for (const child of Object.values(outcome.children ?? {})) emitted.add(child.messageKey);
        }
      }
    }
    expect(emitted.size).toBeGreaterThan(6);
    for (const key of emitted) {
      expect(en.has(key), `en ${key}`).toBe(true);
      expect(fa.has(key), `fa ${key}`).toBe(true);
    }
  });

  it("and no type answers with an English sentence", () => {
    for (const type of allFieldTypes()) {
      const outcome = run(spec({ type: type.key }), { deliberately: "wrong" });
      if (!outcome.ok) {
        // A key, not prose — which is what lets the same refusal arrive in the
        // reader's own language.
        expect(outcome.messageKey, type.key).toMatch(/^field\.[a-z_.]+$/);
      }
    }
  });
});

describe("the registry answers for a type nobody wrote", () => {
  it("refuses rather than skipping", () => {
    expect(getFieldType("telepathy")).toBeUndefined();
    expect(rejection(spec({ type: "telepathy" }), "x").messageKey).toBe("field.unknown_type");
  });
});
