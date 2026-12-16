import { describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  checkedRows,
  defineReferenceData,
  type ReferenceDataInput,
} from "../../src/data/reference/define.js";
import { canonical, fieldsHash } from "../../src/data/reference/ledger.js";
import { buildReferenceRegistry } from "../../src/data/reference/registry.js";
import { defineKernel, defineModule } from "../../src/modules/define.js";
import { buildModuleRegistry } from "../../src/modules/registry.js";

/**
 * The reference-data definitions and their registry (M71 T71.2 AC7), and the
 * canonical form the ledger hashes (the breakdown's named risk: a hash over a
 * serialisation that drifts reads every row as customised).
 */

const store = { read: async () => new Map(), create: async () => {}, update: async () => {} };
const input = (overrides: Partial<ReferenceDataInput> = {}): ReferenceDataInput => ({
  key: "test.rows",
  owner: "kernel",
  description: "Rows for a test.",
  since: "0.0.0-test",
  converge: ["kind"],
  default: ["name"],
  rows: async () => [],
  store,
  ...overrides,
});

const kernelWith = (...keys: Array<[string, string[]?]>) =>
  defineKernel({
    label: "Kernel",
    description: "The kernel.",
    contributes: {
      referenceData: keys.map(([key, dependsOn]) => defineReferenceData(input({ key, dependsOn }))),
    },
  });

describe("defineReferenceData", () => {
  it("refuses a key that is not <domain>.<name>", () => {
    expect(() => defineReferenceData(input({ key: "rows" }))).toThrow("<domain>.<name>");
    expect(() => defineReferenceData(input({ key: "Test.Rows" }))).toThrow("<domain>.<name>");
    expect(defineReferenceData(input({ key: "system-roles.all" })).key).toBe("system-roles.all");
  });

  it("refuses a field in both modes, a field listed twice, and a row of no fields", () => {
    expect(() => defineReferenceData(input({ converge: ["name"], default: ["name"] }))).toThrow(
      "both converge and default",
    );
    expect(() => defineReferenceData(input({ converge: ["kind", "kind"] }))).toThrow("twice");
    expect(() => defineReferenceData(input({ converge: [], default: [] }))).toThrow("no field");
  });

  it("refuses a definition that depends on itself, and freezes what it returns", () => {
    expect(() => defineReferenceData(input({ dependsOn: ["test.rows"] }))).toThrow("itself");
    const definition = defineReferenceData(input());
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.converge)).toBe(true);
  });
});

describe("checkedRows", () => {
  const definition = defineReferenceData(input());

  it("accepts rows carrying exactly the declared fields", () => {
    const rows = [{ key: "a", fields: { kind: "x", name: "A" } }];
    expect(checkedRows(definition, rows)).toBe(rows);
  });

  it("refuses a repeated key, an unclassified field and a missing one", () => {
    const row = { key: "a", fields: { kind: "x", name: "A" } };
    expect(() => checkedRows(definition, [row, row])).toThrow("declared twice");
    expect(() =>
      checkedRows(definition, [{ key: "a", fields: { kind: "x", name: "A", extra: 1 } }]),
    ).toThrow("extra, in neither converge nor default");
    expect(() => checkedRows(definition, [{ key: "a", fields: { kind: "x" } }])).toThrow(
      "lacks name",
    );
  });
});

describe("buildReferenceRegistry", () => {
  it("orders every definition after the ones it depends on (AC7)", () => {
    const registry = buildReferenceRegistry([
      kernelWith(["test.b", ["test.a"]], ["test.c", ["test.b"]], ["test.a"]),
    ]);
    expect(registry.definitions.map((d) => d.key)).toEqual(["test.a", "test.b", "test.c"]);
  });

  it("names a cycle by its path (AC7)", () => {
    expect(() =>
      buildReferenceRegistry([kernelWith(["test.a", ["test.b"]], ["test.b", ["test.a"]])]),
    ).toThrow("Reference data dependency cycle: test.a → test.b → test.a");
  });

  it("refuses a duplicate key and an unknown dependency", () => {
    expect(() => buildReferenceRegistry([kernelWith(["test.a"], ["test.a"])])).toThrow(
      'Reference data "test.a" is contributed twice',
    );
    expect(() => buildReferenceRegistry([kernelWith(["test.a", ["test.gone"]])])).toThrow(
      'depends on an unknown definition: "test.gone"',
    );
  });

  it("refuses a definition whose owner is not the unit contributing it", () => {
    const shop = defineModule({
      id: "shop",
      label: "Shop",
      description: "Sells.",
      contributes: { referenceData: [defineReferenceData(input({ key: "shop.rows" }))] },
    });
    expect(() => buildReferenceRegistry([kernelWith(), shop])).toThrow(
      'names "kernel" as its owner and is contributed by "shop"',
    );
  });

  it("refuses a dependency on a module the owner does not depend on", () => {
    const shop = defineModule({
      id: "shop",
      label: "Shop",
      description: "Sells.",
      contributes: {
        referenceData: [defineReferenceData(input({ key: "shop.rows", owner: "shop" }))],
      },
    });
    const blog = defineModule({
      id: "blog",
      label: "Blog",
      description: "Writes.",
      contributes: {
        referenceData: [
          defineReferenceData(input({ key: "blog.rows", owner: "blog", dependsOn: ["shop.rows"] })),
        ],
      },
    });
    expect(() => buildReferenceRegistry([kernelWith(), shop, blog])).toThrow(
      'depends on "shop.rows", which "shop" owns and "blog" does not depend on',
    );
    // A module may depend on the kernel's, and on a module it depends on.
    const blogOnShop = defineModule({ ...blog, dependsOn: ["shop"] });
    expect(
      buildReferenceRegistry([kernelWith(), shop, blogOnShop]).definitions.map((d) => d.key),
    ).toEqual(["shop.rows", "blog.rows"]);
  });

  it("fails when the modules load, not when an upgrade runs", () => {
    const broken = defineModule({
      id: "broken",
      label: "Broken",
      description: "Depends on nothing that exists.",
      contributes: {
        referenceData: [
          defineReferenceData(input({ key: "broken.rows", owner: "broken", dependsOn: ["x.y"] })),
        ],
      },
    });
    expect(() => buildModuleRegistry(kernelWith(), [broken])).toThrow('unknown definition: "x.y"');
  });
});

describe("the canonical form the ledger hashes", () => {
  it("does not depend on key order", () => {
    expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it("reads a Decimal, a date and a bigint the same way every time", () => {
    expect(canonical(new Prisma.Decimal("453.592370000000"))).toBe(canonical("453.59237"));
    expect(canonical(new Date("2026-09-28T00:00:00Z"))).toBe('"2026-09-28T00:00:00.000Z"');
    expect(canonical(12n)).toBe('"12"');
    expect(canonical(undefined)).toBe(canonical(null));
  });

  it("hashes only the named fields", () => {
    const a = fieldsHash({ name: "A", kind: "x" }, ["name"]);
    expect(a).toBe(fieldsHash({ name: "A", kind: "y" }, ["name"]));
    expect(a).not.toBe(fieldsHash({ name: "B", kind: "x" }, ["name"]));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
