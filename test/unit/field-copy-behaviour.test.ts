import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defineFieldType } from "../../src/services/fields/define.js";
import { allFieldTypes, getFieldType } from "../../src/services/fields/registry.js";
import { FIELD_COPY_BEHAVIOURS } from "../../src/services/fields/types.js";
import type { FieldTypeDefinition } from "../../src/services/fields/types.js";
import {
  behaviourOf,
  copyEntryData,
  remapReferences,
  type FieldTypeLookup,
} from "../../src/services/content/duplicate/field-copy.js";
import {
  DEFAULT_COPY_SCOPE,
  resolveCopyScope,
} from "../../src/services/content/duplicate/scope.js";
import type { ResolvedContentField } from "../../src/models/content/field.types.js";

/**
 * Copy behaviour is DECLARED by the field type, and forgetting fails at boot
 * (M45 T45.1b).
 *
 * The counter-design to `PostReplicationService.fillFeaturesData`, whose ten
 * hardcoded private methods mean the eleventh feature is absent from every
 * duplicate with nothing to notice. Here the copier reads declarations, and a
 * type with none cannot be registered at all.
 */

const base = {
  key: "signature",
  label: "Signature",
  kind: "string",
  strictness: "coercing",
  onEmpty: "null",
  translatability: "text",
  valueSchema: { type: "string" },
  validate: () => ({ ok: true, value: null }),
} as unknown as FieldTypeDefinition;

function field(key: string, type: string, config?: Record<string, unknown>): ResolvedContentField {
  return {
    key,
    label: key,
    type: type as ResolvedContentField["type"],
    required: false,
    config: (config ?? null) as ResolvedContentField["config"],
  };
}

describe("field copy behaviour", () => {
  /** AC1 — a type without a declaration cannot be registered. */
  it("refuses a field type that declares no copy behaviour, at module load", () => {
    expect(() => defineFieldType({ ...base, copyBehaviour: undefined as never })).toThrowError(
      /declares no copyBehaviour/,
    );
    expect(() => defineFieldType({ ...base, copyBehaviour: "duplicate" as never })).toThrowError(
      /declares no copyBehaviour/,
    );
  });

  it("accepts one that does, and freezes it", () => {
    const def = defineFieldType({ ...base, copyBehaviour: "value" });
    expect(def.copyBehaviour).toBe("value");
    expect(Object.isFrozen(def)).toBe(true);
  });

  it("has an answer from every registered type — no default, no silent gap", () => {
    const undeclared = allFieldTypes().filter(
      (type) => !FIELD_COPY_BEHAVIOURS.includes(type.copyBehaviour),
    );
    expect(undeclared.map((t) => t.key)).toEqual([]);
    // The three families that must differ, spot-checked by name rather than by
    // counting: a value, an asset and an edge cannot share one answer.
    expect(getFieldType("text")?.copyBehaviour).toBe("value");
    expect(getFieldType("gallery")?.copyBehaviour).toBe("share");
    expect(getFieldType("reference")?.copyBehaviour).toBe("reference");
  });

  /** AC2 — each declared behaviour produces its declared result. */
  it("produces the declared result for every behaviour", () => {
    const fields = [
      field("headline", "TEXT"),
      field("cover", "IMAGE"),
      field("designer", "REFERENCE"),
      field("sku", "TEXT", { shared: true, unique: true }),
    ];
    const source = {
      headline: "A coat",
      cover: { assetId: "asset-1" },
      designer: "entry-1",
      sku: "SKU-1",
    };

    const copied = copyEntryData(fields, source, {
      scope: DEFAULT_COPY_SCOPE,
      remap: new Map([["entry-1", "entry-1-copy"]]),
    });

    expect(copied.headline).toBe("A coat"); // value
    expect(copied.cover).toEqual({ assetId: "asset-1" }); // share — the same asset
    expect(copied.designer).toBe("entry-1-copy"); // reference — re-pointed
    expect(copied.sku).toBeUndefined(); // regenerate — the copy takes no claim
  });

  it("keeps a reference whose target is NOT being copied", () => {
    const copied = copyEntryData(
      [field("designer", "REFERENCE")],
      { designer: "entry-9" },
      {
        scope: DEFAULT_COPY_SCOPE,
      },
    );
    expect(copied.designer).toBe("entry-9");
  });

  it("re-points a list-valued edge, so a taxonomy field behaves like a single one", () => {
    const copied = copyEntryData(
      [field("tags", "TAXONOMY")],
      { tags: ["t1", "t2"] },
      {
        scope: DEFAULT_COPY_SCOPE,
        remap: new Map([["t1", "t1-copy"]]),
      },
    );
    expect(copied.tags).toEqual(["t1-copy", "t2"]);
  });

  /** AC3 — a new type with a declared behaviour needs no change to the copier. */
  it("copies a field type the copier has never heard of, from its declaration alone", () => {
    const lookup: FieldTypeLookup = (key) =>
      key === "signature" ? { copyBehaviour: "share" } : getFieldType(key);

    const asShare = copyEntryData(
      [field("sig", "SIGNATURE")],
      { sig: { assetId: "a" } },
      {
        scope: DEFAULT_COPY_SCOPE,
        lookup,
      },
    );
    expect(asShare.sig).toEqual({ assetId: "a" });

    // And the SCOPE reaches it too, because the scope gates behaviours rather
    // than types — which is what makes "without its attachments" work for a
    // type nobody had written when the scope was designed.
    const withoutAttachments = copyEntryData(
      [field("sig", "SIGNATURE")],
      { sig: { assetId: "a" } },
      {
        scope: resolveCopyScope({ attachments: false }),
        lookup,
      },
    );
    expect(withoutAttachments.sig).toBeUndefined();
  });

  it("resolves the instance override before the type's declaration", () => {
    const sku = field("sku", "TEXT", { shared: true, unique: true });
    expect(behaviourOf(sku, new Set(["sku"]))).toBe("regenerate");
    expect(behaviourOf(sku, new Set())).toBe("value");
  });

  it("gates each behaviour by the scope rather than by the type", () => {
    const fields = [field("headline", "TEXT"), field("cover", "IMAGE"), field("ref", "REFERENCE")];
    const source = { headline: "h", cover: { assetId: "a" }, ref: "e" };

    expect(
      copyEntryData(fields, source, { scope: resolveCopyScope({ attachments: false }) }),
    ).toEqual({ headline: "h", ref: "e" });
    expect(
      copyEntryData(fields, source, { scope: resolveCopyScope({ references: false }) }),
    ).toEqual({ headline: "h", cover: { assetId: "a" } });
  });

  it("carries a stored key the type no longer declares, rather than discarding it", () => {
    const copied = copyEntryData(
      [field("headline", "TEXT")],
      { headline: "h", retired: 42 },
      {
        scope: DEFAULT_COPY_SCOPE,
      },
    );
    expect(copied.retired).toBe(42);
  });

  /** AC4 — the second pass, for a sibling copied after this one was written. */
  it("re-points a reference in the sweep that runs once every copy exists", () => {
    const fields = [field("designer", "REFERENCE"), field("headline", "TEXT")];
    const remapped = remapReferences(
      fields,
      { designer: "entry-1", headline: "entry-1" },
      new Map([["entry-1", "entry-1-copy"]]),
    );
    expect(remapped).toEqual({ designer: "entry-1-copy", headline: "entry-1" });
  });

  it("returns null from the sweep when nothing changed, so no write happens", () => {
    expect(
      remapReferences([field("designer", "REFERENCE")], { designer: "entry-9" }, new Map()),
    ).toBeNull();
  });

  /**
   * AC5 — the duplication service contains no per-field-type branch.
   *
   * Asserted rather than claimed. The whole task is that the copier stopped
   * knowing what an IMAGE is; a reviewer reading the MR cannot re-check that on
   * every future edit, and this can.
   */
  it("leaves no field-type name in the duplication service", () => {
    const source = readFileSync("src/services/content/entry-duplicate.service.ts", "utf8");
    const typeNames = [
      "IMAGE",
      "VIDEO",
      "GALLERY",
      "ALBUM",
      "REFERENCE",
      "TAXONOMY",
      "RICHTEXT",
      "TEXTAREA",
    ];
    expect(typeNames.filter((name) => source.includes(`"${name}"`))).toEqual([]);
  });
});
