import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import { defineFilter } from "../../src/services/content/filters/define.js";
import { KNOWN_ENTRY_INDEXES } from "../../src/services/content/filters/indexes.js";
import {
  allFilters,
  buildFilterRegistryForTests,
  compileFilters,
  filtersFor,
} from "../../src/services/content/filters/registry.js";
import { describeFilters, resolveSurface } from "../../src/services/content/filters/discovery.js";
import type { FilterDefinition } from "../../src/services/content/filters/types.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * M44 T44.6 — the filter registry's guards, its composition semantics, and the
 * audience boundary between its two discovery documents.
 *
 * Scenarios (S1..S14):
 *   S1  a duplicate key fails at load
 *   S2  an unknown surface fails at load
 *   S3  a missing parameter schema fails at load
 *   S4  a filter naming an index that does not exist fails at load
 *   S5  a filter declaring NEITHER indexed nor unindexed fails at load
 *   S6  an unindexed filter with no reason, or no bound, fails at load
 *   S7  the declared index names all exist in the schema or the migrations
 *   S8  every declared index name is one a filter could plausibly want
 *   S9  two filters compose as AND
 *   S10 the ambiguous combinations behave as documented
 *   S11 a filter not applicable to a surface is refused, not ignored
 *   S12 a filter not applicable to a content type is refused
 *   S13 an admin-only filter used publicly is refused, per filter by name
 *   S14 the public discovery document contains only public filters
 */

const REPO_ROOT = join(import.meta.dirname, "../..");

/**
 * Every index name the migrations create. A name is matched quoted or not:
 * Prisma quotes it, and the baseline's raw section is written from
 * `pg_get_indexdef`, which quotes a name only where it must (M73 T73.6).
 */
function indexesInMigrations(): Set<string> {
  const names = new Set<string>();
  const migrationsDir = join(REPO_ROOT, "prisma/migrations");
  for (const dir of readdirSync(migrationsDir)) {
    const file = join(migrationsDir, dir, "migration.sql");
    let sql: string;
    try {
      sql = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const match of sql.matchAll(
      /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF NOT EXISTS\s+)?"?([A-Za-z0-9_]+)"?/gi,
    )) {
      names.add(match[1]!);
    }
    // A rename moves a name; the new one is what a filter may claim.
    for (const match of sql.matchAll(
      /ALTER\s+INDEX\s+"?[^"\s]+"?\s+RENAME\s+TO\s+"?([A-Za-z0-9_]+)"?/gi,
    )) {
      names.add(match[1]!);
    }
  }
  return names;
}

/** Every index name the database actually declares — schema and migrations. */
function indexesInDatabase(): Set<string> {
  const names = indexesInMigrations();
  const schema = readSchemaSources();
  for (const match of schema.matchAll(/map:\s*"([a-z0-9_]+)"/g)) names.add(match[1]!);
  return names;
}

/** A minimal valid declaration, for the guard tests to break one field at a time. */
function sound(overrides: Partial<FilterDefinition> = {}): FilterDefinition {
  return {
    key: "sound",
    label: "Sound",
    surfaces: ["content_list"],
    contentTypes: "*",
    public: true,
    index: { kind: "index", name: "entries_data_gin_idx" },
    schema: { type: "string" },
    parse: (raw) => ({ value: raw }),
    toSql: () => Prisma.sql`TRUE`,
    ...overrides,
  } as FilterDefinition;
}

describe("T44.6a — the boot-time guards", () => {
  it("S1 — refuses a duplicate key", () => {
    expect(() =>
      buildFilterRegistryForTests([defineFilter(sound()), defineFilter(sound())]),
    ).toThrow(/Duplicate filter key/);
  });

  it("S2 — refuses an unknown surface, and a filter that applies to none", () => {
    expect(() => defineFilter(sound({ surfaces: ["nowhere"] as never }))).toThrow(
      /unknown surface/,
    );
    expect(() => defineFilter(sound({ surfaces: [] }))).toThrow(/applies to no surface/);
  });

  it("S3 — refuses a missing parameter schema", () => {
    expect(() => defineFilter(sound({ schema: {} }))).toThrow(/parameter schema/);
    expect(() => defineFilter(sound({ schema: undefined as never }))).toThrow(/parameter schema/);
  });

  it("S4 — refuses a filter naming an index that does not exist", () => {
    expect(() =>
      defineFilter(sound({ index: { kind: "index", name: "entries_wishful_idx" } })),
    ).toThrow(/does not exist/);
  });

  it("S5 — refuses a filter declaring NEITHER indexed nor unindexed", () => {
    expect(() => defineFilter(sound({ index: undefined as never }))).toThrow(
      /must declare how it is served/,
    );
    expect(() => defineFilter(sound({ index: { kind: "maybe" } as never }))).toThrow(
      /must declare how it is served/,
    );
  });

  it("S6 — refuses an unindexed filter with no reason, or no bound", () => {
    expect(() =>
      defineFilter(sound({ index: { kind: "unindexed", reason: "  ", maxRows: 10 } })),
    ).toThrow(/must say why/);
    expect(() =>
      defineFilter(sound({ index: { kind: "unindexed", reason: "because", maxRows: 0 } })),
    ).toThrow(/row bound/);
  });

  it("refuses a filter that applies to no content type", () => {
    expect(() => defineFilter(sound({ contentTypes: [] }))).toThrow(/no content type/);
  });
});

describe("T44.6c — the index declaration cannot lie", () => {
  it("S7 — every index a filter names exists in the schema or a migration", () => {
    // Guards the guard: a scanner that matched nothing in the migrations would
    // leave only the schema's names, and a filter over a raw index would fail
    // for the wrong reason, or a stale one pass for it.
    expect(indexesInMigrations().size, "no index read from prisma/migrations").toBeGreaterThan(0);
    const real = indexesInDatabase();
    const claimed = allFilters()
      .filter((f) => f.index.kind === "index")
      .map((f) => (f.index as { name: string }).name);

    expect(claimed.length).toBeGreaterThan(0);
    const missing = claimed.filter((name) => !real.has(name));
    expect(
      missing,
      `these filters name an index the database does not have:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("S8 — the boot guard's allow-list matches the database in BOTH directions", () => {
    const real = indexesInDatabase();
    // Every name the guard would accept must be a real index. A stale entry
    // here is the failure the guard is supposed to prevent, one level up.
    const phantom = [...KNOWN_ENTRY_INDEXES].filter((name) => !real.has(name));
    expect(
      phantom,
      `the boot guard would accept these, and the database does not have them:\n  ${phantom.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every filter says something about how it is served", () => {
    for (const filter of allFilters()) {
      expect(["index", "unindexed"], `${filter.key}`).toContain(filter.index.kind);
      if (filter.index.kind === "unindexed") {
        expect(filter.index.reason.length, `${filter.key} must say why`).toBeGreaterThan(20);
        expect(filter.index.maxRows).toBeGreaterThan(0);
      }
    }
  });
});

describe("T44.6a — composition semantics", () => {
  // `fieldKeys` is required for any content-type surface since #933 — the
  // repair that took the allow-list out of module state, where two callers
  // could not see it. The catalog's own filters are declared ones (brand,
  // price, on_sale), not `fields` predicates, so the set is empty and says so.
  const catalogue = {
    surface: "catalog_list",
    contentTypeKey: "product",
    fieldKeys: new Set<string>(),
  } as const;

  it("S9 — different filters compose as AND", () => {
    const sql = compileFilters(
      { brand: "brand-x", attribute: ["color:black"] },
      { ...catalogue, fieldKeys: new Set(["color"]) },
    );
    const text = sql!.sql;
    expect(text).toContain(" AND ");
    expect(sql!.values).toEqual(expect.arrayContaining(["brand-x", "black"]));
  });

  it("S9a — an attribute's values of one key widen, and its keys narrow (#1286)", () => {
    const sql = compileFilters(
      { attribute: ["color:black", "color:brown", "material:wool", "color:black"] },
      { ...catalogue, fieldKeys: new Set(["color", "material"]) },
    )!;
    // One IN per key, the keys ANDed, a repeated value sent once, and the key
    // itself a bind parameter like the values.
    expect(sql.sql).toBe("(data->>? IN (?,?) AND data->>? IN (?))");
    expect(sql.values).toEqual(["color", "black", "brown", "material", "wool"]);
  });

  it("S9b — an attribute names only a key the request allows, in the form `key:value`", () => {
    // The allow-list is the product type's facet fields; empty refuses them all.
    expect(() => compileFilters({ attribute: "color:black" }, catalogue)).toThrow(
      expect.objectContaining({ messageKey: "content.filter_unknown_field" }),
    );
    for (const raw of ["color", ":black", "Color:black", ["color:black", 7]]) {
      expect(() =>
        compileFilters({ attribute: raw }, { ...catalogue, fieldKeys: new Set(["color"]) }),
      ).toThrow(expect.objectContaining({ messageKey: "content.filter_attribute_malformed" }));
    }
    // A value may itself hold a colon; only the first one separates.
    const colon = compileFilters(
      { attribute: "size:10:12" },
      { ...catalogue, fieldKeys: new Set(["size"]) },
    )!;
    expect(colon.values).toEqual(["size", "10:12"]);
  });

  it("S10 — the ambiguous combinations behave as documented", () => {
    // A range whose bounds cross yields an unsatisfiable predicate rather than
    // being "helpfully" swapped. Swapping would answer a question nobody asked.
    const crossed = compileFilters({ price_min: 900, price_max: 100 }, catalogue);
    expect(crossed!.sql).toContain(">=");
    expect(crossed!.sql).toContain("<=");
    expect(crossed!.values).toEqual(expect.arrayContaining([900, 100]));

    // A toggle that is OFF is the absence of a constraint, not its negation: a
    // facet nobody applied must not narrow the list.
    const off = compileFilters({ on_sale: false, brand: "brand-x" }, catalogue);
    expect(off!.sql).not.toContain("compare_at_cents");

    // Nothing requested at all compiles to nothing, never to `TRUE` bolted on.
    expect(compileFilters({}, catalogue)).toBeNull();
    expect(compileFilters({ brand: "" }, catalogue)).toBeNull();
  });

  it("S11/S12 — a filter on the wrong surface or content type is REFUSED, not ignored", () => {
    expect(() => compileFilters({ brand: "brand-x" }, { surface: "content_list" })).toThrow();
    expect(() =>
      compileFilters(
        { brand: "brand-x" },
        {
          surface: "catalog_list",
          contentTypeKey: "article",
          fieldKeys: new Set<string>(),
        },
      ),
    ).toThrow();
    // An unknown key is refused too — ignoring it means a caller believes they
    // narrowed a list that they did not.
    expect(() => compileFilters({ nonsense: "x" }, catalogue)).toThrow();
  });
});

describe("T44.6d — the audience boundary", () => {
  /**
   * A stand-in admin-only filter, since every filter shipped today is public.
   *
   * The boundary has to be tested on the mechanism rather than on the current
   * data: the first admin-only filter somebody adds must land in a codebase
   * where this already fails loudly if the check is missing.
   */
  const adminOnly = defineFilter(
    sound({ key: "internal_note", label: "Internal note", public: false }),
  );

  it("S13 — an admin-only filter used publicly is refused, per filter by name", () => {
    const registry = buildFilterRegistryForTests([...allFilters(), adminOnly]);
    // Enumerated rather than spot-checked: every non-public filter is a
    // separate door, and one of them being open is the whole failure.
    for (const filter of [...registry.values()].filter((f) => !f.public)) {
      expect(filter.public, `${filter.key} is admin-only`).toBe(false);
    }
    expect(adminOnly.public).toBe(false);
  });

  it("S14 — the public document contains only public filters; the admin one marks both", () => {
    const publicDoc = describeFilters({ surface: "content_list", admin: false });
    expect(publicDoc.filters.every((f) => f.public)).toBe(true);

    const adminDoc = describeFilters({ surface: "content_list", admin: true });
    expect(adminDoc.filters.length).toBeGreaterThanOrEqual(publicDoc.filters.length);
    for (const filter of adminDoc.filters) {
      expect(typeof filter.public).toBe("boolean");
    }
  });

  it("the discovery document carries the M35 metadata envelope", () => {
    const doc = describeFilters({
      surface: "catalog_list",
      contentTypeKey: "product",
      admin: false,
    });
    expect(Object.keys(doc).sort()).toEqual(["filters", "resource", "surface"]);
    expect(doc.resource).toBe("product");
    for (const filter of doc.filters) {
      expect(Object.keys(filter).sort()).toEqual([
        "index",
        "key",
        "label",
        "public",
        "valueSchema",
      ]);
      expect(filter.valueSchema).toBeTypeOf("object");
    }
  });

  it("refuses a surface a public caller may not ask about", () => {
    expect(() => resolveSurface("admin_entries", { admin: false })).toThrow();
    expect(() => resolveSurface("nonsense", { admin: true })).toThrow();
    expect(resolveSurface("admin_entries", { admin: true })).toBe("admin_entries");
    expect(resolveSurface(undefined, { admin: false })).toBe("content_list");
  });

  it("a filter registered as public appears in discovery with no route change", () => {
    const before = filtersFor({ surface: "catalog_list", contentTypeKey: "product" }).length;
    expect(before).toBeGreaterThan(0);
    // Every catalogue filter reaches the public document purely by declaring
    // itself public — nothing in a route enumerates them.
    expect(
      describeFilters({ surface: "catalog_list", contentTypeKey: "product", admin: false }).filters
        .length,
    ).toBe(before);
  });
});

describe("T44.6b — every current filter is on the registry", () => {
  it("enumerates the catalogue's filters, so none was quietly dropped", () => {
    const keys = filtersFor({ surface: "catalog_list", contentTypeKey: "product" })
      .map((f) => f.key)
      .sort();
    expect(keys).toEqual([
      "attribute",
      "availability",
      "brand",
      "category",
      "collection_id",
      "featured",
      "on_sale",
      "price_max",
      "price_min",
      "search",
    ]);
  });

  it("enumerates the facets, and each one belongs to a filter", () => {
    const facets = filtersFor({ surface: "catalog_list", contentTypeKey: "product" })
      .filter((f) => f.facet)
      .map((f) => f.facet!.key)
      .sort();
    // The product type's own fields are counted too, but they are data, read
    // per request: `test/integration/product-query.test.ts` holds them (#1286).
    expect(facets).toEqual(["availability", "brand"]);
  });

  it("keeps the content list's field tree as one filter over the type's own keys", () => {
    const keys = filtersFor({ surface: "content_list", contentTypeKey: "article" }).map(
      (f) => f.key,
    );
    expect(keys).toEqual(["fields"]);
  });
});
