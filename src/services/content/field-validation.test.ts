import { describe, expect, it } from "vitest";
import { validateContentData, type ValidateContentContext } from "./field-validation.js";
import type { ResolvedContentField } from "../../models/content/field.types.js";
import { composeFirstParty } from "../../../test/helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// T1.2 — the content-field validation engine (pure, no DB).
//
// Scenarios:
//  S1  required-but-missing fails, naming the field.
//  S2  optional-but-missing yields a null value (no error).
//  S3  TEXT respects minLength/maxLength.
//  S4  NUMBER coerces, rejects NaN/non-numbers, respects config.min/max.
//  S5  BOOLEAN: false is a real value; a required missing boolean fails.
//  S6  DATE rejects a non-ISO string, accepts ISO.
//  S7  URL rejects a non-http(s)/malformed URL.
//  S8  IMAGE/VIDEO/GALLERY are asset-backed: require an existing asset of the right kind.
//  S9  SELECT rejects a value outside options.
//  S10 MULTISELECT rejects a non-array and any out-of-options element.
//  S11 REFERENCE fails when unresolved or of the wrong type; passes when it matches.
//  S12 GROUP validates each item, scopes errors to `[index].subKey`, rejects depth > 2.
//  S13 unknown keys are rejected (nothing arbitrary reaches `data`).
//  S14 success returns coerced values and no extra keys.
//  S15 the engine performs no DB access — references resolve via the injected callback only.

/** Resolvers that never touch a DB — `refs` maps ref ids → type key, `assets` maps asset ids → kind. */
function ctxWith(
  refs: Record<string, string> = {},
  assets: Record<string, "IMAGE" | "VIDEO"> = {},
): ValidateContentContext {
  return {
    resolveReferenceTypes: (ids) =>
      Promise.resolve(new Map(ids.filter((id) => id in refs).map((id) => [id, refs[id]!]))),
    resolveAssetKinds: (ids) =>
      Promise.resolve(new Map(ids.filter((id) => id in assets).map((id) => [id, assets[id]!]))),
  };
}

function field(
  overrides: Partial<ResolvedContentField> & Pick<ResolvedContentField, "key" | "type">,
): ResolvedContentField {
  return { label: overrides.key, required: false, ...overrides };
}

describe("validateContentData", () => {
  it("S1: a required field that is missing fails, naming the field", async () => {
    const { values, errors } = await validateContentData(
      [field({ key: "headline", type: "TEXT", required: true })],
      {},
      ctxWith(),
    );
    expect(errors.headline).toMatch(/required/i);
    expect(values).not.toHaveProperty("headline");
  });

  it("S2: an optional missing field yields a null value with no error", async () => {
    const { values, errors } = await validateContentData(
      [field({ key: "subtitle", type: "TEXT" })],
      {},
      ctxWith(),
    );
    expect(errors).toEqual({});
    expect(values.subtitle).toBeNull();
  });

  it("S3: TEXT respects minLength/maxLength", async () => {
    const fields = [field({ key: "t", type: "TEXT", minLength: 3, maxLength: 5 })];
    expect((await validateContentData(fields, { t: "ab" }, ctxWith())).errors.t).toMatch(
      /at least/,
    );
    expect((await validateContentData(fields, { t: "abcdef" }, ctxWith())).errors.t).toMatch(
      /at most/,
    );
    const ok = await validateContentData(fields, { t: "abcd" }, ctxWith());
    expect(ok.errors).toEqual({});
    expect(ok.values.t).toBe("abcd");
  });

  it("S4: NUMBER coerces, rejects non-numbers, respects min/max", async () => {
    const fields = [field({ key: "n", type: "NUMBER", config: { min: 0, max: 10 } })];
    expect((await validateContentData(fields, { n: "nope" }, ctxWith())).errors.n).toMatch(
      /number/i,
    );
    expect((await validateContentData(fields, { n: -1 }, ctxWith())).errors.n).toMatch(/at least/);
    expect((await validateContentData(fields, { n: 11 }, ctxWith())).errors.n).toMatch(/at most/);
    const ok = await validateContentData(fields, { n: "7" }, ctxWith());
    expect(ok.errors).toEqual({});
    expect(ok.values.n).toBe(7); // coerced to a number
  });

  it("S5: BOOLEAN treats false as a real value; a required missing boolean fails", async () => {
    const optional = await validateContentData(
      [field({ key: "b", type: "BOOLEAN" })],
      { b: false },
      ctxWith(),
    );
    expect(optional.errors).toEqual({});
    expect(optional.values.b).toBe(false);

    const requiredMissing = await validateContentData(
      [field({ key: "b", type: "BOOLEAN", required: true })],
      {},
      ctxWith(),
    );
    expect(requiredMissing.errors.b).toMatch(/required/i);

    const coerced = await validateContentData(
      [field({ key: "b", type: "BOOLEAN" })],
      { b: "true" },
      ctxWith(),
    );
    expect(coerced.values.b).toBe(true);
  });

  it("S6: DATE rejects a non-ISO string and accepts an ISO date", async () => {
    const fields = [field({ key: "d", type: "DATE" })];
    expect((await validateContentData(fields, { d: "31/12/2026" }, ctxWith())).errors.d).toMatch(
      /iso/i,
    );
    const ok = await validateContentData(fields, { d: "2026-08-05" }, ctxWith());
    expect(ok.errors).toEqual({});
    expect(ok.values.d).toBe("2026-08-05");
  });

  it("S7: URL rejects malformed/non-http URLs", async () => {
    const fields = [field({ key: "u", type: "URL" })];
    expect(
      (await validateContentData(fields, { u: "not a url" }, ctxWith())).errors.u,
    ).toBeTruthy();
    expect(
      (await validateContentData(fields, { u: "ftp://x.io" }, ctxWith())).errors.u,
    ).toBeTruthy();
    const ok = await validateContentData(fields, { u: "https://example.com/x" }, ctxWith());
    expect(ok.errors).toEqual({});
    expect(ok.values.u).toBe("https://example.com/x");
  });

  it("S8: IMAGE requires an existing image asset; rejects missing or a video id", async () => {
    const fields = [field({ key: "img", type: "IMAGE" })];
    // asset doesn't exist
    expect(
      (await validateContentData(fields, { img: { assetId: "a404" } }, ctxWith())).errors.img,
    ).toMatch(/exist/i);
    // a VIDEO asset in an IMAGE field
    expect(
      (await validateContentData(fields, { img: { assetId: "v1" } }, ctxWith({}, { v1: "VIDEO" })))
        .errors.img,
    ).toMatch(/image/i);
    // valid, with alt override
    const ok = await validateContentData(
      fields,
      { img: { assetId: "i1", alt: "Bag" } },
      ctxWith({}, { i1: "IMAGE" }),
    );
    expect(ok.errors).toEqual({});
    expect(ok.values.img).toEqual({ assetId: "i1", alt: "Bag" });
    // a bare assetId string is accepted too
    const bare = await validateContentData(fields, { img: "i1" }, ctxWith({}, { i1: "IMAGE" }));
    expect(bare.values.img).toEqual({ assetId: "i1" });
  });

  it("S8b: VIDEO requires an existing video asset", async () => {
    const fields = [field({ key: "clip", type: "VIDEO" })];
    expect(
      (await validateContentData(fields, { clip: { assetId: "i1" } }, ctxWith({}, { i1: "IMAGE" })))
        .errors.clip,
    ).toMatch(/video/i);
    const ok = await validateContentData(
      fields,
      { clip: { assetId: "v1" } },
      ctxWith({}, { v1: "VIDEO" }),
    );
    expect(ok.errors).toEqual({});
    expect(ok.values.clip).toEqual({ assetId: "v1" });
  });

  it("S8c: GALLERY preserves order and rejects a wrong-kind item", async () => {
    const assets = { i1: "IMAGE", i2: "IMAGE", v1: "VIDEO" } as const;
    const imageGallery = [field({ key: "album", type: "GALLERY" })]; // default IMAGE
    const bad = await validateContentData(
      imageGallery,
      { album: [{ assetId: "i1" }, { assetId: "v1" }] },
      ctxWith({}, assets),
    );
    expect(bad.errors["album[1]"]).toMatch(/image/i);

    const ok = await validateContentData(
      imageGallery,
      { album: [{ assetId: "i2", alt: "second" }, { assetId: "i1" }] },
      ctxWith({}, assets),
    );
    expect(ok.errors).toEqual({});
    expect(ok.values.album).toEqual([{ assetId: "i2", alt: "second" }, { assetId: "i1" }]);

    const videoGallery = [field({ key: "vids", type: "GALLERY", config: { assetKind: "VIDEO" } })];
    const okv = await validateContentData(
      videoGallery,
      { vids: [{ assetId: "v1" }] },
      ctxWith({}, assets),
    );
    expect(okv.values.vids).toEqual([{ assetId: "v1" }]);
  });

  it("S9: SELECT rejects a value outside its options", async () => {
    const fields = [
      field({ key: "c", type: "SELECT", config: { options: [{ value: "a" }, { value: "b" }] } }),
    ];
    expect((await validateContentData(fields, { c: "z" }, ctxWith())).errors.c).toBeTruthy();
    const ok = await validateContentData(fields, { c: "b" }, ctxWith());
    expect(ok.values.c).toBe("b");
  });

  it("S10: MULTISELECT rejects a non-array and out-of-options elements", async () => {
    const fields = [
      field({
        key: "m",
        type: "MULTISELECT",
        config: { options: [{ value: "a" }, { value: "b" }] },
      }),
    ];
    expect((await validateContentData(fields, { m: "a" }, ctxWith())).errors.m).toBeTruthy();
    expect((await validateContentData(fields, { m: ["a", "z"] }, ctxWith())).errors.m).toBeTruthy();
    const ok = await validateContentData(fields, { m: ["a", "b"] }, ctxWith());
    expect(ok.values.m).toEqual(["a", "b"]);
  });

  it("S11: REFERENCE fails when unresolved or wrong-typed, passes when it matches", async () => {
    const fields = [
      field({ key: "coll", type: "REFERENCE", config: { refContentTypeKey: "collection" } }),
    ];
    // Not found.
    expect((await validateContentData(fields, { coll: "missing" }, ctxWith())).errors.coll).toMatch(
      /exist/i,
    );
    // Wrong type.
    const wrong = await validateContentData(fields, { coll: "e1" }, ctxWith({ e1: "blog-post" }));
    expect(wrong.errors.coll).toMatch(/type/i);
    // Correct.
    const ok = await validateContentData(fields, { coll: "e1" }, ctxWith({ e1: "collection" }));
    expect(ok.errors).toEqual({});
    expect(ok.values.coll).toBe("e1");
  });

  it("S12: GROUP validates each item, scopes errors, and rejects depth > 2", async () => {
    const faqs = field({
      key: "faqs",
      type: "GROUP",
      config: {
        subFields: [
          { key: "q", type: "TEXT", required: true },
          { key: "a", type: "TEXT", required: true },
        ],
      },
    });
    const bad = await validateContentData(
      [faqs],
      { faqs: [{ q: "Why?", a: "Because" }, { q: "How?" }] },
      ctxWith(),
    );
    expect(bad.errors["faqs[1].a"]).toMatch(/required/i);
    expect(bad.errors["faqs[0].q"]).toBeUndefined();

    const ok = await validateContentData(
      [faqs],
      { faqs: [{ q: "Why?", a: "Because" }] },
      ctxWith(),
    );
    expect(ok.errors).toEqual({});
    expect(ok.values.faqs).toEqual([{ q: "Why?", a: "Because" }]);

    // Depth 3 (group → group → group) is rejected.
    const deep = field({
      key: "l1",
      type: "GROUP",
      config: {
        subFields: [
          {
            key: "l2",
            type: "GROUP",
            config: { subFields: [{ key: "l3", type: "GROUP", config: { subFields: [] } }] },
          },
        ],
      },
    });
    const tooDeep = await validateContentData([deep], { l1: [{ l2: [{ l3: [{}] }] }] }, ctxWith());
    expect(tooDeep.errors["l1[0].l2[0].l3"]).toMatch(/deep/i);
  });

  it("S13: unknown keys are rejected", async () => {
    const { errors } = await validateContentData(
      [field({ key: "known", type: "TEXT" })],
      { known: "ok", sneaky: "payload" },
      ctxWith(),
    );
    expect(errors.sneaky).toMatch(/unknown/i);
  });

  it("S14: success returns only coerced field values, no extras", async () => {
    const { values, errors } = await validateContentData(
      [
        field({ key: "title", type: "TEXT", required: true }),
        field({ key: "count", type: "NUMBER" }),
        field({ key: "live", type: "BOOLEAN" }),
      ],
      { title: "  Hi  ", count: "3", live: "true" },
      ctxWith(),
    );
    expect(errors).toEqual({});
    expect(values).toEqual({ title: "Hi", count: 3, live: true });
  });

  it("S15: never resolves references it wasn't given ids for (pure, DB-free)", async () => {
    const seen: string[] = [];
    const ctx: ValidateContentContext = {
      resolveReferenceTypes: (ids) => {
        seen.push(...ids);
        return Promise.resolve(new Map(ids.map((id) => [id, "collection"])));
      },
      resolveAssetKinds: () => Promise.resolve(new Map()),
    };
    await validateContentData(
      [
        field({ key: "ref", type: "REFERENCE", config: { refContentTypeKey: "collection" } }),
        field({ key: "plain", type: "TEXT" }),
      ],
      { ref: "e1", plain: "text" },
      ctx,
    );
    expect(seen).toEqual(["e1"]); // only the actual reference id, nothing else
  });
});
