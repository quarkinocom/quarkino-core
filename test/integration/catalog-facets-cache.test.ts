import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  bustCatalogFacets,
  cachedFacets,
  facetsKey,
} from "../../src/lib/cache/catalog-facets-cache.js";

/**
 * The storefront's facet counts, cached (#1138), against the real Redis.
 *
 * The cache is what takes `GET /catalog/facets` under tier 1's budget, and a
 * cache that answers the wrong reader is worse than no cache: a members-only
 * piece counted into an anonymous visitor's sidebar is the disclosure M48
 * gates the listing against. So the key is tested for what it must separate,
 * not only for what it must share.
 */
describe("the facet counts cache (#1138)", () => {
  /** A filter set no other test uses, so runs cannot share an entry. */
  const fresh = () => ({
    filters: { color: `c-${randomUUID()}` },
    entitlements: [],
    storefront: null,
  });

  it("computes a sidebar once, and serves the same filter set from the cache", async () => {
    const input = fresh();
    const compute = vi.fn(async () => ({ color: [{ value: "black", count: 2 }] }));
    expect(await cachedFacets(input, compute)).toEqual({ color: [{ value: "black", count: 2 }] });
    expect(await cachedFacets(input, compute)).toEqual({ color: [{ value: "black", count: 2 }] });
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("treats the same filters in another order as the same sidebar", async () => {
    const color = `c-${randomUUID()}`;
    expect(facetsKey("1", { filters: { color, brand: "b" }, storefront: null })).toBe(
      facetsKey("1", { storefront: null, filters: { brand: "b", color } }),
    );
  });

  it("🔒 never answers one reader with another's counts: entitlements and shop are the key", async () => {
    const base = fresh();
    const compute = vi.fn(async () => ({ n: compute.mock.calls.length }));
    await cachedFacets(base, compute);
    await cachedFacets({ ...base, entitlements: ["vip"] }, compute);
    await cachedFacets({ ...base, storefront: "org_other" }, compute);
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it("🔴 a bump makes every cached sidebar stale at once", async () => {
    const input = fresh();
    const compute = vi.fn(async () => ({ at: compute.mock.calls.length }));
    await cachedFacets(input, compute);
    await bustCatalogFacets();
    expect(await cachedFacets(input, compute)).toEqual({ at: 2 });
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("🔴 an entry write reaches it: `bustContentPagesForEntry` bumps the counts", async () => {
    // The bump sits in the one call every entry write already makes. If it
    // ever moves out, a product made members-only would be counted into the
    // anonymous sidebar for the rest of the TTL.
    const { bustContentPagesForEntry } =
      await import("../../src/services/content/content-page.service.js");
    const input = fresh();
    const compute = vi.fn(async () => ({ at: compute.mock.calls.length }));
    await cachedFacets(input, compute);
    await bustContentPagesForEntry(`cl${randomUUID().replace(/-/g, "").slice(0, 23)}`);
    await cachedFacets(input, compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });
});
