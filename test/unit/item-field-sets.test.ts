import { describe, expect, it } from "vitest";
import { validateContentData } from "../../src/services/content/field-validation.js";
import { validateFieldConfig } from "../../src/services/content/config-validation.js";
import { validateSpecValues } from "../../src/services/spec/spec-validation.js";
import { resolveData } from "../../src/services/content/content-view.js";
import type { ResolvedContentField } from "../../src/models/content/field.types.js";
import type { ResolvedSpecKey } from "../../src/models/spec/spec.types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * An album item that carries what the album needs (M35 T35.2b).
 *
 * The actual product change, and the request the Quark study records as one of
 * that product's most-asked and never-answered: a gallery item's shape was
 * fixed in code — title, description, link, each toggleable, nothing addable.
 * Here it is a declared field-set, and the DEFAULT is exactly the shape it had
 * before, so an album nobody has configured cannot tell the difference.
 */

const ctx = (assets: Record<string, string> = { a1: "IMAGE", a2: "IMAGE" }) => ({
  resolveReferenceTypes: () => Promise.resolve(new Map<string, string>()),
  resolveAssetKinds: () => Promise.resolve(new Map(Object.entries(assets)) as never),
});

function album(config: Record<string, unknown>): ResolvedContentField {
  return {
    key: "shots",
    label: "Shots",
    type: "ALBUM",
    required: false,
    config: config as never,
  };
}

describe("today's album shape is a declaration, not a migration", () => {
  it("stores exactly what it used to when nothing is configured (AC1)", async () => {
    const { values, errors } = await validateContentData(
      [album({ assetKind: "IMAGE" })],
      { shots: [{ assetId: "a1", title: "Dawn", caption: "On the ridge" }, { assetId: "a2" }] },
      ctx(),
    );
    expect(errors).toEqual({});
    // An unanswered item field is ABSENT, not null — the stored bytes are the
    // ones the fixed shape produced, which is why no album row is migrated.
    expect(values.shots).toEqual([
      { assetId: "a1", title: "Dawn", caption: "On the ridge" },
      { assetId: "a2" },
    ]);
  });

  it("still accepts a bare asset id as an item", async () => {
    const { values, errors } = await validateContentData(
      [album({ assetKind: "IMAGE" })],
      { shots: ["a1"] },
      ctx(),
    );
    expect(errors).toEqual({});
    expect(values.shots).toEqual([{ assetId: "a1" }]);
  });

  it("accepts a field the operator added, validated by its own type (AC2)", async () => {
    const configured = album({
      assetKind: "IMAGE",
      itemFields: [
        { key: "photographer", label: "Photographer", type: "text" },
        { key: "shot_on", label: "Shot on", type: "date" },
      ],
    });
    const good = await validateContentData(
      [configured],
      { shots: [{ assetId: "a1", photographer: "Ansel", shot_on: "1941-11-01" }] },
      ctx(),
    );
    expect(good.errors).toEqual({});
    expect(good.values.shots).toEqual([
      { assetId: "a1", photographer: "Ansel", shot_on: "1941-11-01" },
    ]);

    // The date is a date because the registry says so — nothing in the album
    // knows what a date is.
    const bad = await validateContentData(
      [configured],
      { shots: [{ assetId: "a1", shot_on: "3/4/2020" }] },
      ctx(),
    );
    expect(bad.errors["shots[0].shot_on"]).toBeTruthy();
  });

  it("drops a field the album no longer declares", async () => {
    const narrowed = album({
      assetKind: "IMAGE",
      itemFields: [{ key: "caption", label: "Caption", type: "text" }],
    });
    const { values } = await validateContentData(
      [narrowed],
      { shots: [{ assetId: "a1", title: "gone", caption: "kept" }] },
      ctx(),
    );
    // "…and can drop a field it does not want" — the goal, in one assertion.
    expect(values.shots).toEqual([{ assetId: "a1", caption: "kept" }]);
  });

  it("refuses an item field-set the surface would not allow", () => {
    // A shared vocabulary is only safe behind the allow-list: an album item
    // must not be able to contain another album because a field-set can hold
    // anything.
    expect(() =>
      validateFieldConfig("ALBUM", {
        assetKind: "IMAGE",
        itemFields: [{ key: "Bad Key", label: "x", type: "TEXT" }],
      } as never),
    ).toThrow();
  });
});

describe("the public payload derives from the declaration (AC1, AC2)", () => {
  const asset = {
    id: "a1",
    url: "/media/a1",
    originalName: "dawn.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 10,
    width: 1,
    height: 1,
    durationSec: null,
    kind: "IMAGE",
  };

  function view(config: Record<string, unknown>, data: Record<string, unknown>) {
    return resolveData(
      [{ key: "shots", type: "ALBUM", config: config as never }],
      data,
      new Map(),
      new Map([["a1", asset as never]]),
      { typeKey: "gallery", slug: "one", baseUrl: "https://x.test" },
    );
  }

  it("emits the same keys, in the same order, for an unconfigured album", () => {
    const before = view(
      { assetKind: "IMAGE" },
      {
        shots: [{ assetId: "a1", title: "Dawn", caption: "On the ridge" }],
      },
    );
    const item = (before.shots as { items: Record<string, unknown>[] }).items[0]!;
    // Byte-identical is the strongest regression proof available here, and key
    // ORDER is half of it — `title` and `caption` are written where they were.
    expect(
      JSON.stringify(item).startsWith('{"index":0,"title":"Dawn","caption":"On the ridge"'),
    ).toBe(true);
  });

  it("emits a field the operator added, with no change to the view code", () => {
    const after = view(
      {
        assetKind: "IMAGE",
        itemFields: [{ key: "photographer", label: "Photographer", type: "text" }],
      },
      { shots: [{ assetId: "a1", photographer: "Ansel" }] },
    );
    const item = (after.shots as { items: Record<string, unknown>[] }).items[0]!;
    expect(item.photographer).toBe("Ansel");
    expect(item).not.toHaveProperty("title");
  });
});

describe("a spec row may carry more than one typed value (AC5)", () => {
  function key(config: Record<string, unknown>): ResolvedSpecKey {
    return {
      id: "k1",
      key: "weight",
      label: "Weight",
      type: "GROUP",
      unit: null,
      options: [],
      config: config as never,
    };
  }

  it("validates each item's fields, strictly, as spec sheets always read", () => {
    const weight = key({
      subFields: [
        { key: "variant", label: "Variant", type: "text" },
        { key: "kg", label: "Kilograms", type: "number" },
      ],
    });
    const { values, errors } = validateSpecValues([weight], {
      k1: [
        { variant: "dry", kg: 2 },
        { variant: "with battery", kg: 2.4 },
      ],
    });
    expect(errors).toEqual({});
    // Two typed values on one row, instead of two keys whose relationship
    // lived in the operator's head.
    expect(values.k1).toEqual([
      { variant: "dry", kg: 2 },
      { variant: "with battery", kg: 2.4 },
    ]);

    // A spec key reads strictly (D1), and the field-set inherits that: a
    // numeric STRING is not a number here, as it is not anywhere else in a
    // spec sheet.
    const coerced = validateSpecValues([weight], { k1: [{ variant: "dry", kg: "2" }] });
    // Reported under the failing item AND field, as a spec key's error map is
    // keyed by its uuid — the path is where a reader learns which row it was.
    expect(coerced.errors["k1[0].kg"]).toBeTruthy();
  });
});
