import { describe, expect, it } from "vitest";
import { defineImporter } from "./define.js";
import { buildRegistryForTests } from "./registry.js";
import { defineExporter } from "../export/define.js";
import type { ExporterDefinition } from "../export/types.js";
import type { ImporterDefinition } from "./types.js";

/**
 * The importer contract's boot-time guards (M42 T42.2a AC1, AC5, AC6).
 *
 * Every one of these throws at MODULE LOAD, which is the point: an importer
 * writes production data from a file a human uploaded, so a malformed one must
 * stop the process starting rather than half-apply a catalogue.
 *
 * AC1 — that an importer and its exporter agree on columns — is not asserted
 * here by comparing two lists, because there is only one list. An importer
 * DERIVES its columns from the exporter it names. The tests below check the
 * consequences of that derivation instead: that a computed column cannot be
 * silently accepted and dropped, and that a stale read-only entry is caught.
 */

const PAIRED_EXPORTER = "test_import.things";

/** A minimal exporter for the importers below to derive from. */
function testExporter(overrides: Partial<ExporterDefinition> = {}): ExporterDefinition {
  return defineExporter({
    key: PAIRED_EXPORTER,
    label: "Things",
    permission: "content_types.export",
    fileStem: "things",
    scope: {
      model: "ContentType",
      listPermission: "content_types.list",
      ownerNote: "A content type has no operator-owner column.",
    },
    filterSchema: { type: "object", properties: {}, additionalProperties: false },
    columns: [
      {
        key: "reference",
        label: "Reference",
        type: "text",
        source: { model: "ContentType", column: "key" },
      },
      {
        key: "name",
        label: "Name",
        type: "text",
        source: { model: "ContentType", column: "name" },
      },
    ],
    cursorField: "id",
    page: async () => ({ rows: [], nextCursor: null }),
    count: async () => 0,
    ...overrides,
  });
}

function importer(overrides: Partial<ImporterDefinition> = {}): ImporterDefinition {
  return {
    key: PAIRED_EXPORTER,
    label: "Things",
    exporterKey: PAIRED_EXPORTER,
    permission: "content_types.edit",
    readOnly: ["reference"],
    match: {
      columns: ["reference"],
      find: async () => ({ kind: "none" as const }),
    },
    apply: async () => ({ action: "create" as const, recordId: "x", model: "ContentType" }),
    model: "ContentType",
    ...overrides,
  };
}

describe("defineImporter", () => {
  it("derives its columns from the paired exporter, whole", () => {
    const resolved = defineImporter(importer(), testExporter());

    // Keys, labels AND types, in the exporter's order. Nothing was restated in
    // the importer, so nothing can drift.
    expect(resolved.columns).toEqual([
      { key: "reference", label: "Reference", type: "text", readOnly: true },
      { key: "name", label: "Name", type: "text", readOnly: false },
    ]);
    expect(resolved.writableColumns.map((column) => column.key)).toEqual(["name"]);
  });

  it("refuses an exporter that is not the one it names, or none (M76 D76.4)", () => {
    expect(() => defineImporter(importer({ exporterKey: "nope.missing" }), testExporter())).toThrow(
      /names the exporter "nope.missing" and was given "test_import.things"/,
    );
    expect(() => defineImporter(importer(), undefined as unknown as ExporterDefinition)).toThrow(
      /pairs with the exporter "test_import.things", and was given none/,
    );
  });

  it("refuses a permission the catalog does not declare (AC5)", () => {
    expect(() =>
      defineImporter(importer({ permission: "things.invented" }), testExporter()),
    ).toThrow(/not in the catalog/);
  });

  it("refuses a duplicate key at registry build (AC5)", () => {
    const one = defineImporter(importer(), testExporter());
    expect(() => buildRegistryForTests([one, one])).toThrow(/Duplicate importer key/);
  });

  it("REFUSES a computed column that is not marked read-only", () => {
    // The failure this prevents is silent: an import that accepts a lifetime
    // total, has nowhere to put it, and drops the operator's edit on the floor
    // while reporting success. Every "do the columns agree" test would pass.
    const exporter = testExporter({
      columns: [
        {
          key: "reference",
          label: "Reference",
          type: "text",
          source: { model: "ContentType", column: "key" },
        },
        {
          key: "name",
          label: "Name",
          type: "text",
          source: { model: "ContentType", column: "name" },
        },
        { key: "entry_count", label: "Entries", type: "integer", computed: "count of entries" },
      ],
    });

    expect(() => defineImporter(importer(), exporter)).toThrow(
      /must mark the column "entry_count" read-only/,
    );

    // And it is accepted once declared, so the guard is about the DECLARATION
    // rather than about computed columns being forbidden.
    expect(() =>
      defineImporter(importer({ readOnly: ["reference", "entry_count"] }), exporter),
    ).not.toThrow();
  });

  it("refuses a read-only entry naming a column the exporter no longer has", () => {
    // This is what a stale entry looks like after an exporter drops a column,
    // and leaving it would be a quiet lie about what the file contains.
    expect(() =>
      defineImporter(importer({ readOnly: ["reference", "gone"] }), testExporter()),
    ).toThrow(/marks "gone" read-only, but the exporter/);
  });

  it("refuses a match rule with no columns (AC6)", () => {
    expect(() =>
      defineImporter(
        importer({ match: { columns: [], find: async () => ({ kind: "none" as const }) } }),
        testExporter(),
      ),
    ).toThrow(/at least one match column/);
  });

  it("refuses a match column the file will not carry (AC6)", () => {
    expect(() =>
      defineImporter(
        importer({
          match: { columns: ["not_a_column"], find: async () => ({ kind: "none" as const }) },
        }),
        testExporter(),
      ),
    ).toThrow(/matches on "not_a_column", which is not one of the exporter's columns/);
  });

  it("refuses an importer that could not change anything", () => {
    expect(() =>
      defineImporter(importer({ readOnly: ["reference", "name"] }), testExporter()),
    ).toThrow(/marks every column read-only/);
  });
});

describe("defineImporter — a match column cannot be withheld (#758)", () => {
  it("refuses a match column the exporter gates on a permission of its own", () => {
    // An operator without the permission would have the column withheld, then
    // could not name any record, and every row of their file would create one.
    const gated = testExporter({
      columns: [
        {
          key: "reference",
          label: "Reference",
          type: "text",
          source: { model: "ContentType", column: "key" },
          permission: "inventory_cost.view",
        },
        {
          key: "name",
          label: "Name",
          type: "text",
          source: { model: "ContentType", column: "name" },
        },
      ],
    });
    expect(() => defineImporter(importer(), gated)).toThrow(
      /matches on "reference", which the exporter gates on a permission/,
    );
  });
});
