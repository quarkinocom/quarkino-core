import { describe, expect, it } from "vitest";
import { validateFieldConfig } from "./config-validation.js";
import { validateContentData, type ValidateContentContext } from "./field-validation.js";
import type { AssetKind } from "../../generated/prisma/enums.js";
import type { ResolvedContentField } from "../../models/content/field.types.js";
import { composeFirstParty } from "../../../test/helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// T18.1 — the ALBUM content-field type: config-time structural validation and
// value-time item validation (kind match, title/caption bounds, item cap).

/** The i18n messageKey of the AppError a thunk throws (M27 — text is catalog-resolved). */
function throwKey(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { messageKey?: string }).messageKey;
  }
  throw new Error("expected the call to throw");
}

function ctxWith(assets: Record<string, AssetKind> = {}): ValidateContentContext {
  return {
    resolveReferenceTypes: () => Promise.resolve(new Map()),
    resolveAssetKinds: (ids) =>
      Promise.resolve(new Map(ids.filter((id) => id in assets).map((id) => [id, assets[id]!]))),
  };
}

function field(
  overrides: Partial<ResolvedContentField> & Pick<ResolvedContentField, "key" | "type">,
): ResolvedContentField {
  return { label: overrides.key, required: false, ...overrides };
}

describe("ALBUM config validation (T18.1)", () => {
  it("accepts IMAGE/VIDEO/RAW asset kinds and defaults access to public", () => {
    expect(validateFieldConfig("ALBUM", { assetKind: "RAW" })).toEqual({
      assetKind: "RAW",
      access: "public",
    });
    expect(validateFieldConfig("ALBUM", null)).toEqual({ assetKind: "IMAGE", access: "public" });
  });

  it("rejects an invalid assetKind or access", () => {
    expect(throwKey(() => validateFieldConfig("ALBUM", { assetKind: "SVG" }))).toBe(
      "content.field_album_asset_kind",
    );
    expect(
      throwKey(() => validateFieldConfig("ALBUM", { access: "everyone" as unknown as "public" })),
    ).toBe("content.field_album_access");
  });

  it("keeps leadFormSlug only on a lead album; rejects it elsewhere", () => {
    expect(validateFieldConfig("ALBUM", { access: "lead", leadFormSlug: "whitepaper" })).toEqual({
      assetKind: "IMAGE",
      access: "lead",
      leadFormSlug: "whitepaper",
    });
    expect(
      throwKey(() => validateFieldConfig("ALBUM", { access: "members", leadFormSlug: "x" })),
    ).toBe("content.field_lead_form_slug_context");
  });

  it("carries an optional per-album allowedMime narrowing", () => {
    const c = validateFieldConfig("ALBUM", {
      assetKind: "RAW",
      access: "members",
      allowedMime: ["application/pdf", ""],
    });
    expect(c?.allowedMime).toEqual(["application/pdf"]);
  });
});

describe("ALBUM value validation (T18.1)", () => {
  const albumField = (config: Record<string, unknown>) =>
    field({ key: "docs", type: "ALBUM", config });

  it("accepts a FILE (RAW) album with title/caption, preserving order", async () => {
    const { values, errors } = await validateContentData(
      [albumField({ assetKind: "RAW", access: "members" })],
      { docs: [{ assetId: "a1", title: "Guide", caption: "The full guide" }, { assetId: "a2" }] },
      ctxWith({ a1: "RAW", a2: "RAW" }),
    );
    expect(errors).toEqual({});
    expect(values.docs).toEqual([
      { assetId: "a1", title: "Guide", caption: "The full guide" },
      { assetId: "a2" },
    ]);
  });

  it("rejects an item whose asset kind mismatches the album kind", async () => {
    const { errors } = await validateContentData(
      [albumField({ assetKind: "RAW" })],
      { docs: [{ assetId: "img" }] },
      ctxWith({ img: "IMAGE" }),
    );
    expect(errors["docs[0]"]).toMatch(/must be raw/i);
  });

  it("rejects a non-existent asset and a non-array value", async () => {
    const missing = await validateContentData(
      [albumField({ assetKind: "IMAGE" })],
      { docs: [{ assetId: "ghost" }] },
      ctxWith({}),
    );
    expect(missing.errors["docs[0]"]).toMatch(/does not exist/i);

    const notArray = await validateContentData(
      [albumField({ assetKind: "IMAGE" })],
      { docs: { assetId: "a1" } },
      ctxWith({ a1: "IMAGE" }),
    );
    expect(notArray.errors.docs).toMatch(/list/i);
  });

  it("bounds an item's title length", async () => {
    const { errors } = await validateContentData(
      [albumField({ assetKind: "RAW" })],
      { docs: [{ assetId: "a1", title: "x".repeat(501) }] },
      ctxWith({ a1: "RAW" }),
    );
    // Keyed by the item's FIELD since T35.2b, not by the item: an album's item
    // shape is a declared field-set now, so a too-long title reports where a
    // too-long anything else would. The path names both halves.
    expect(errors["docs[0].title"]).toMatch(/at most 500/i);
  });

  it("caps the number of album items", async () => {
    const items = Array.from({ length: 201 }, (_, i) => ({ assetId: `a${i}` }));
    const { errors } = await validateContentData(
      [albumField({ assetKind: "IMAGE" })],
      { docs: items },
      ctxWith({}),
    );
    expect(errors.docs).toMatch(/at most 200/i);
  });
});
