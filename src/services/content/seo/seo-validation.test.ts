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
    expect(r.errors.bogus).toMatch(/unknown/i);
  });

  it("rejects over-length meta and a bad canonical path", () => {
    expect(validateSeo({ metaTitle: "x".repeat(121) }).errors.metaTitle).toMatch(/at most/);
    expect(validateSeo({ metaDescription: "x".repeat(321) }).errors.metaDescription).toMatch(
      /at most/,
    );
    expect(validateSeo({ canonicalPath: "no-leading-slash" }).errors.canonicalPath).toMatch(
      /starting with/,
    );
  });

  it("rejects wrong types and a bad twitter card", () => {
    expect(validateSeo({ noindex: "yes" }).errors.noindex).toBeTruthy();
    expect(validateSeo({ keywords: "a,b" }).errors.keywords).toBeTruthy();
    expect(validateSeo({ keywords: [1, 2] }).errors.keywords).toBeTruthy();
    expect(validateSeo({ twitterCard: "banner" }).errors.twitterCard).toBeTruthy();
  });
});
