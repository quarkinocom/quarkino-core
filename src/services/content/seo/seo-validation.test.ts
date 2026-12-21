import { describe, expect, it } from "vitest";
import { validateSeo } from "./seo-validation.js";

describe("validateSeo", () => {
  it("normalizes a full valid input", () => {
    const r = validateSeo({
      metaTitle: "  A Title  ",
      metaDescription: "A description",
      ogImage: "asset-1",
      ogType: "article",
      canonicalPath: "/journal/a",
      noindex: true,
      keywords: ["a", "a", " b "],
      twitterCard: "summary_large_image",
    });
    expect(r.ok).toBe(true);
    expect(r.value).toEqual({
      metaTitle: "A Title",
      metaDescription: "A description",
      ogImage: "asset-1",
      ogType: "article",
      canonicalPath: "/journal/a",
      noindex: true,
      keywords: ["a", "b"], // trimmed + de-duped
      twitterCard: "summary_large_image",
    });
  });

  it("treats null/empty as no SEO", () => {
    expect(validateSeo(null)).toEqual({ ok: true, errors: {}, value: null });
    expect(validateSeo({}).value).toBeNull();
    expect(validateSeo({ metaTitle: "   " }).value).toBeNull();
  });

  it("maps legacy title/description keys onto the new shape", () => {
    const r = validateSeo({ title: "Legacy", description: "Old", ogImage: "a1" });
    expect(r.ok).toBe(true);
    expect(r.value).toEqual({ metaTitle: "Legacy", metaDescription: "Old", ogImage: "a1" });
  });

  it("rejects an unknown key", () => {
    const r = validateSeo({ metaTitle: "ok", bogus: 1 });
    expect(r.ok).toBe(false);
    expect(r.errors.bogus).toBe("validation.additionalProperties");
  });

  it("rejects over-length meta and a bad canonical path, each with its key and its limit", () => {
    const refused = (input: unknown) => {
      const { errors, errorParams } = validateSeo(input);
      return { errors, errorParams };
    };
    expect(refused({ metaTitle: "x".repeat(121) })).toEqual({
      errors: { metaTitle: "validation.maxLength" },
      errorParams: { metaTitle: { limit: 120 } },
    });
    expect(refused({ metaDescription: "x".repeat(321) })).toEqual({
      errors: { metaDescription: "validation.maxLength" },
      errorParams: { metaDescription: { limit: 320 } },
    });
    expect(refused({ canonicalPath: "no-leading-slash" })).toEqual({
      errors: { canonicalPath: "entry.seo_path_not_rooted" },
      errorParams: {},
    });
  });

  it("rejects wrong types and a bad twitter card", () => {
    expect(validateSeo({ noindex: "yes" }).errors.noindex).toBeTruthy();
    expect(validateSeo({ keywords: "a,b" }).errors.keywords).toBeTruthy();
    expect(validateSeo({ keywords: [1, 2] }).errors.keywords).toBeTruthy();
    expect(validateSeo({ twitterCard: "banner" }).errors.twitterCard).toBeTruthy();
  });
});
