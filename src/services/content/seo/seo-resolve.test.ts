import { describe, expect, it } from "vitest";
import { resolveSeo } from "./seo-resolve.js";

describe("resolveSeo", () => {
  it("falls back to the title and first text field when SEO is empty", () => {
    const r = resolveSeo({
      title: "Silk Scarf",
      seo: null,
      fields: { color: "", subtitle: "A hand-rolled silk scarf" },
    });
    expect(r.metaTitle).toBe("Silk Scarf");
    expect(r.metaDescription).toBe("A hand-rolled silk scarf");
    expect(r.noindex).toBe(false);
    expect(r.keywords).toEqual([]);
  });

  it("prefers explicit SEO over fallbacks", () => {
    const r = resolveSeo({
      title: "Title",
      seo: { metaTitle: "SEO Title", metaDescription: "SEO desc", noindex: true },
      fields: { body: "field text" },
    });
    expect(r.metaTitle).toBe("SEO Title");
    expect(r.metaDescription).toBe("SEO desc");
    expect(r.noindex).toBe(true);
  });

  it("tolerates a legacy blob and never throws on a bad one", () => {
    expect(resolveSeo({ title: "T", seo: { title: "Legacy" }, fields: {} }).metaTitle).toBe(
      "Legacy",
    );
    // An invalid stored blob is ignored, not fatal — the title still resolves.
    expect(resolveSeo({ title: "T", seo: { noindex: "bad" }, fields: {} }).metaTitle).toBe("T");
  });

  it("truncates a long description fallback", () => {
    const long = "x".repeat(500);
    const r = resolveSeo({ title: "T", seo: null, fields: { body: long } });
    expect(r.metaDescription!.length).toBeLessThanOrEqual(200);
    expect(r.metaDescription!.endsWith("…")).toBe(true);
  });

  const DEFAULTS = {
    defaultTitle: "Demo Site",
    titleTemplate: "%s · Quarkino Demo",
    defaultDescription: "Site default description",
    defaultOgImage: "asset-default",
    twitterHandle: "@example",
  };

  it("applies site defaults: title template, description + og fallbacks, twitter handle", () => {
    const r = resolveSeo({ title: "Silk Scarf", seo: null, fields: {} }, DEFAULTS);
    expect(r.metaTitle).toBe("Silk Scarf · Quarkino Demo"); // template wraps the title
    expect(r.metaDescription).toBe("Site default description"); // no field → site default
    expect(r.ogImage).toBe("asset-default"); // no per-entry → site default asset id
    expect(r.twitterHandle).toBe("@example");
  });

  it("an explicit metaTitle is used verbatim (no template wrapping)", () => {
    const r = resolveSeo({ title: "T", seo: { metaTitle: "Custom Title" }, fields: {} }, DEFAULTS);
    expect(r.metaTitle).toBe("Custom Title");
  });

  it("a per-entry ogImage overrides the site default", () => {
    const r = resolveSeo({ title: "T", seo: { ogImage: "asset-own" }, fields: {} }, DEFAULTS);
    expect(r.ogImage).toBe("asset-own");
  });
});
