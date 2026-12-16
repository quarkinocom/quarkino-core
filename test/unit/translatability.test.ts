import { describe, expect, it } from "vitest";
import { defineFieldType } from "../../src/services/fields/define.js";
import { allFieldTypes, getFieldType } from "../../src/services/fields/registry.js";
import {
  FIELD_TRANSLATABILITY,
  TRANSLATABILITY_RANK,
  type FieldTypeDefinition,
} from "../../src/services/fields/types.js";
import {
  applyTranslations,
  collectTranslatable,
  reassembleRichText,
  splitRichText,
  toTranslateItems,
  translatabilityOf,
} from "../../src/services/content/translatable-entry.js";

/**
 * Translatability is DECLARED, and a field marked `never_send` never reaches a
 * provider (M45 T45.2b).
 *
 * #101 says it plainly: declared, not guessed. The assertions that matter here
 * inspect the OUTGOING PAYLOAD rather than trusting the caller — a leak test
 * that checks the caller's intention checks the wrong thing.
 */

const base = {
  key: "signature",
  label: "Signature",
  kind: "string",
  strictness: "coercing",
  onEmpty: "null",
  copyBehaviour: "value",
  valueSchema: { type: "string" },
  validate: () => ({ ok: true, value: null }),
} as unknown as FieldTypeDefinition;

const field = (key: string, type: string, config?: Record<string, unknown>) => ({
  key,
  type,
  config: config ?? null,
});

describe("declared translatability", () => {
  /** AC1 — boot fails for a type with no declaration. */
  it("refuses a field type that declares no translatability, at module load", () => {
    expect(() => defineFieldType({ ...base, translatability: undefined as never })).toThrowError(
      /declares no translatability/,
    );
    expect(() => defineFieldType({ ...base, translatability: "maybe" as never })).toThrowError(
      /declares no translatability/,
    );
  });

  it("has an answer from every registered type", () => {
    const undeclared = allFieldTypes().filter(
      (type) => !FIELD_TRANSLATABILITY.includes(type.translatability),
    );
    expect(undeclared.map((t) => t.key)).toEqual([]);
    expect(getFieldType("text")?.translatability).toBe("text");
    expect(getFieldType("richtext")?.translatability).toBe("rich_text");
    expect(getFieldType("group")?.translatability).toBe("structured");
  });

  /** AC4 — a reference or a numeric field is copied, not translated. */
  it("copies a reference, a number and an address rather than translating them", () => {
    for (const key of ["reference", "taxonomy", "number", "date", "boolean", "email", "url"]) {
      expect(getFieldType(key)?.translatability, key).toBe("copy");
    }
  });

  /** AC6 — an override may restrict and never widen. */
  it("lets a per-field override restrict, and ignores one that would widen", () => {
    expect(translatabilityOf(field("body", "TEXT"))).toBe("text");
    expect(translatabilityOf(field("body", "TEXT", { translatability: "never_send" }))).toBe(
      "never_send",
    );
    expect(translatabilityOf(field("body", "TEXT", { translatability: "copy" }))).toBe("copy");

    // The one that matters: a `never_send` TYPE cannot be widened from a content
    // type's configuration, or the egress control would belong to whoever edits
    // one. `reference` is `copy`; asking for `text` is ignored.
    expect(translatabilityOf(field("designer", "REFERENCE", { translatability: "text" }))).toBe(
      "copy",
    );
    expect(TRANSLATABILITY_RANK.never_send).toBeGreaterThan(TRANSLATABILITY_RANK.text);
  });

  it("ignores an override that is not part of the vocabulary at all", () => {
    expect(translatabilityOf(field("body", "TEXT", { translatability: "yes please" }))).toBe(
      "text",
    );
  });
});

describe("what leaves the system", () => {
  const fields = [
    field("title", "TEXT"),
    field("body", "RICHTEXT"),
    field("internalNote", "TEXTAREA", { translatability: "never_send" }),
    field("designer", "REFERENCE"),
    field("price", "NUMBER"),
    field("cover", "IMAGE"),
    field("items", "GROUP", {
      subFields: [
        { key: "caption", type: "text" },
        { key: "assetId", type: "reference" },
      ],
    }),
  ];
  const data = {
    title: "A coat",
    body: "<p>Wool, <strong>lined</strong>.</p>",
    internalNote: "SECRET-DO-NOT-SEND",
    designer: "entry-1",
    price: 129,
    cover: { assetId: "asset-1" },
    items: [
      { caption: "Front view", assetId: "asset-2" },
      { caption: "Back view", assetId: "asset-3" },
    ],
  };

  /** AC2 — asserted on the payload, not on the caller's intention. */
  it("keeps a never_send field out of the outgoing payload entirely", () => {
    const payload = JSON.stringify(toTranslateItems(collectTranslatable(fields, data)));
    expect(payload).not.toContain("SECRET-DO-NOT-SEND");
    expect(payload).not.toContain("internalNote");
  });

  it("sends nothing that is declared copy — no ids, no numbers, no asset names", () => {
    const payload = JSON.stringify(toTranslateItems(collectTranslatable(fields, data)));
    expect(payload).not.toContain("entry-1");
    expect(payload).not.toContain("asset-1");
    expect(payload).not.toContain("129");
  });

  it("sends the prose, and the prose inside a repeatable group", () => {
    const items = toTranslateItems(collectTranslatable(fields, data));
    const keys = items.map((item) => item.key);
    expect(keys).toContain("title");
    expect(keys).toContain("items[0].caption");
    expect(keys).toContain("items[1].caption");
    // The reference inside the group is copied like any other reference.
    expect(keys.some((key) => key.includes("assetId"))).toBe(false);
  });

  it("sends an empty field as nothing at all, rather than as an empty string", () => {
    const collected = collectTranslatable([field("title", "TEXT")], { title: "   " });
    expect(collected).toEqual([]);
  });
});

describe("rich text keeps its structure", () => {
  const html =
    '<p>Wool, <strong>lined</strong>.</p><ul><li>Made in Italy</li></ul><img src="a.png">';

  /** AC3 — no block lost, and the markup byte for byte. */
  it("sends the text nodes and never the markup", () => {
    const collected = collectTranslatable([field("body", "RICHTEXT")], { body: html });
    expect(collected.map((c) => c.text)).toEqual(["Wool, ", "lined", ".", "Made in Italy"]);
    expect(JSON.stringify(collected)).not.toContain("<strong>");
    expect(JSON.stringify(collected)).not.toContain("a.png");
  });

  it("puts the answers back between the tags they came from", () => {
    const fields = [field("body", "RICHTEXT")];
    const collected = collectTranslatable(fields, { body: html });
    const answers = new Map(collected.map((c) => [c.path, `«${c.text}»`]));

    const result = applyTranslations(fields, { body: html }, answers).body as string;
    expect(result).toBe(
      '<p>«Wool, »<strong>«lined»</strong>«.»</p><ul><li>«Made in Italy»</li></ul><img src="a.png">',
    );
    // Every tag survives, in order and unchanged.
    expect(result.match(/<[^>]*>/g)).toEqual(html.match(/<[^>]*>/g));
  });

  it("leaves an untranslated node exactly as it was, rather than blanking it", () => {
    const fields = [field("body", "RICHTEXT")];
    const result = applyTranslations(fields, { body: html }, new Map()).body;
    expect(result).toBe(html);
  });

  it("does not send whitespace or a bare entity to a paid provider", () => {
    const { textIndexes, chunks } = splitRichText("<p> </p><p>&nbsp;&mdash;</p><p>Real</p>");
    expect(textIndexes.map((index) => chunks[index])).toEqual(["Real"]);
  });

  it("reassembles a document it changed nothing in, byte for byte", () => {
    const { chunks } = splitRichText(html);
    expect(reassembleRichText(chunks, new Map())).toBe(html);
  });
});

describe("writing the answers back", () => {
  it("translates the prose inside a repeatable group, per item", () => {
    const fields = [field("items", "GROUP", { subFields: [{ key: "caption", type: "text" }] })];
    const data = { items: [{ caption: "Front" }, { caption: "Back" }] };
    const answers = new Map([
      ["items[0].caption", "جلو"],
      ["items[1].caption", "پشت"],
    ]);
    expect(applyTranslations(fields, data, answers)).toEqual({
      items: [{ caption: "جلو" }, { caption: "پشت" }],
    });
  });

  it("never writes into a field it never sent", () => {
    const fields = [
      field("designer", "REFERENCE"),
      field("note", "TEXT", { translatability: "never_send" }),
    ];
    const data = { designer: "entry-1", note: "SECRET" };
    const answers = new Map([
      ["designer", "somebody else"],
      ["note", "leaked"],
    ]);
    expect(applyTranslations(fields, data, answers)).toEqual(data);
  });
});
