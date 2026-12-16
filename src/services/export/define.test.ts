import { describe, expect, it } from "vitest";
import { composeFirstParty } from "../../../test/helpers/composition.js";
import { KERNEL_TABLE_SCOPE } from "../authz/scoped-tables.js";
import { KERNEL_PERSONAL_DATA } from "../privacy/personal-data.js";
import { assertExporterGoverned, defineExporter } from "./define.js";
import { columnIsPersonal, personalColumnsOf } from "./personal-columns.js";
import { assertTransferStatus } from "./transfer-status.js";
import type { ExportColumn, ExporterDefinition } from "./types.js";

// Personal data is the known units' models (M76 D76.4): this file reads it with no app.
await composeFirstParty();

/**
 * The exporter contract's boot-time guards (M42 T42.1a AC1, AC2, AC5, AC6).
 *
 * Every one of these is a mistake that must stop the process starting. The
 * alternative — finding out at the request — is on this surface the difference
 * between a 500 and a file containing more than it should.
 */

const COLUMN: ExportColumn = {
  key: "id",
  label: "Id",
  type: "text",
  computed: "the row's own identifier",
};

/**
 * An exporter as a composition takes it: defined as it loads, then held to the
 * data registries where the units are composed (M76 D76.4). The kernel's own
 * models are enough for a test double that exports users.
 */
function composed(def: ExporterDefinition): ExporterDefinition {
  const defined = defineExporter(def);
  assertExporterGoverned(defined, {
    scoped: (model) => Object.hasOwn(KERNEL_TABLE_SCOPE, model),
    classify: (model) => KERNEL_PERSONAL_DATA[model],
  });
  return defined;
}

function draft(overrides: Partial<ExporterDefinition> = {}): ExporterDefinition {
  return {
    key: "test.things",
    label: "Things",
    permission: "users.export",
    fileStem: "things",
    filterSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: {
      model: "User",
      listPermission: "users.list",
      ownerNote: "a test double owns nothing.",
    },
    columns: [COLUMN],
    cursorField: "id",
    page: async () => ({ rows: [], nextCursor: null }),
    count: async () => 0,
    ...overrides,
  };
}

describe("defineExporter — the shape guards", () => {
  it("accepts a well-formed definition and freezes it", () => {
    const def = defineExporter(draft());
    expect(Object.isFrozen(def)).toBe(true);
  });

  it.each([["Things"], ["things"], ["things."], [".things"], ["Test.Things"]])(
    "refuses the key %j — dotted snake_case, as every other registry here enforces",
    (key) => {
      expect(() => defineExporter(draft({ key }))).toThrow(/dotted snake_case/);
    },
  );

  it("refuses a permission the catalog does not declare (AC2)", () => {
    expect(() => defineExporter(draft({ permission: "users.exprot" }))).toThrow(
      /not in the catalog/,
    );
  });

  it("refuses a filter schema that accepts anything it did not declare", () => {
    expect(() =>
      defineExporter(
        draft({ filterSchema: { type: "object", properties: {}, additionalProperties: true } }),
      ),
    ).toThrow(/additionalProperties: false/);
  });

  it("refuses a definition with no cursor field — a paged read needs a stable order", () => {
    expect(() => defineExporter(draft({ cursorField: "  " }))).toThrow(/cursorField/);
  });

  it("refuses a duplicate column key", () => {
    expect(() => defineExporter(draft({ columns: [COLUMN, { ...COLUMN }] }))).toThrow(
      /declares the column "id" twice/,
    );
  });

  it("refuses a column that declares neither a source nor a reason for being computed", () => {
    const orphan: ExportColumn = { key: "x", label: "X", type: "text" };
    expect(() => defineExporter(draft({ columns: [orphan] }))).toThrow(
      /either source .* or computed/s,
    );
  });

  it("refuses a column that declares both — it would be saying two things at once", () => {
    const both: ExportColumn = {
      key: "x",
      label: "X",
      type: "text",
      source: { model: "User", column: "email" },
      computed: "also derived, somehow",
    };
    expect(() => defineExporter(draft({ columns: [both] }))).toThrow(/and not both/);
  });

  it("refuses a source naming a model personal-data.ts does not classify", () => {
    const bogus: ExportColumn = {
      key: "x",
      label: "X",
      type: "text",
      source: { model: "Userz", column: "email" },
    };
    // Defined as it loads, refused where the units are composed.
    expect(() => defineExporter(draft({ columns: [bogus] }))).not.toThrow();
    expect(() => composed(draft({ columns: [bogus] }))).toThrow(/does not classify/);
  });

  it("refuses a model scoped-tables.ts does not classify, where the units are composed", () => {
    const unscoped = draft({ scope: { ...draft().scope, model: "Userz" } });
    expect(() => defineExporter(unscoped)).not.toThrow();
    expect(() => composed(unscoped)).toThrow(/scopes on the model "Userz"/);
  });

  it("refuses money with no currency column — a figure without its unit is a wrong figure", () => {
    const money: ExportColumn = {
      key: "total",
      label: "Total",
      type: "money",
      computed: "the order total in minor units",
    };
    expect(() => defineExporter(draft({ columns: [money] }))).toThrow(/must name its currencyKey/);
  });

  it("refuses a currencyKey that is not one of the columns", () => {
    const money: ExportColumn = {
      key: "total",
      label: "Total",
      type: "money",
      currencyKey: "ccy",
      computed: "the order total in minor units",
    };
    expect(() => defineExporter(draft({ columns: [money] }))).toThrow(/not one of its columns/);
  });
});

describe("defineExporter — the personal-column gate (AC6, D42.4)", () => {
  const personal: ExportColumn = {
    key: "email",
    label: "Email",
    type: "text",
    source: { model: "User", column: "email" },
  };

  it("refuses an exporter carrying personal columns without a personal permission", () => {
    expect(() => composed(draft({ columns: [COLUMN, personal] }))).toThrow(
      /must name the personalColumnPermission/,
    );
  });

  it("names the offending columns in the refusal, so the author knows which", () => {
    expect(() => composed(draft({ columns: [COLUMN, personal] }))).toThrow(/\(email\)/);
  });

  it("accepts one that names the permission", () => {
    const def = composed(
      draft({ columns: [COLUMN, personal], personalColumnPermission: "users.personal.export" }),
    );
    expect(def.personalColumnPermission).toBe("users.personal.export");
  });

  it("refuses a personal permission on an exporter that has no personal columns", () => {
    expect(() => composed(draft({ personalColumnPermission: "users.personal.export" }))).toThrow(
      /no personal columns/,
    );
  });

  /**
   * The sharp end of D42.4. `grantCovers` matches segment-wise, so a
   * two-segment permission IS reachable from a wildcard on its resource —
   * which would mean the personal columns arrive with the base export right in
   * one careless grant, silently, which is the whole failure the split exists
   * to prevent.
   */
  it("refuses a two-segment personal permission, because a wildcard would cover it", () => {
    expect(() =>
      defineExporter(
        draft({ columns: [COLUMN, personal], personalColumnPermission: "users.export" }),
      ),
    ).toThrow(/covered by a wildcard grant/);
  });
});

describe("personal columns are DERIVED from personal-data.ts, never declared", () => {
  /**
   * The structural half of the no-drift guarantee, and the reason it is a
   * guarantee rather than a test that two lists agree: there is no field on
   * `ExportColumn` for a definition to declare personal-ness with. It cannot
   * disagree with `personal-data.ts` because it cannot state an opinion.
   */
  it("gives ExportColumn no way to declare a column personal", () => {
    const column: ExportColumn = {
      key: "email",
      label: "Email",
      type: "text",
      source: { model: "User", column: "email" },
    };
    expect(Object.keys(column)).not.toContain("personal");
    expect(columnIsPersonal(column)).toBe(true);
  });

  it("reads a scrubbed model's own column list — User.email is a person's", () => {
    expect(
      columnIsPersonal({
        key: "e",
        label: "E",
        type: "text",
        source: { model: "User", column: "email" },
      }),
    ).toBe(true);
    expect(
      columnIsPersonal({
        key: "p",
        label: "P",
        type: "text",
        source: { model: "User", column: "phone" },
      }),
    ).toBe(true);
  });

  it("does not invent personal-ness for a column an erasure leaves alone", () => {
    // `locale` is deliberately absent from `User`'s scrub list — the map says
    // so in a comment — because a language preference on a row that names
    // nobody identifies nobody.
    expect(
      columnIsPersonal({
        key: "l",
        label: "L",
        type: "text",
        source: { model: "User", column: "locale" },
      }),
    ).toBe(false);
  });

  it("treats every column of a deleted-on-erasure model as personal", () => {
    // `Address` is `erase: "delete"` with no column list, because the whole row
    // is somebody's home.
    expect(
      columnIsPersonal({
        key: "c",
        label: "C",
        type: "text",
        source: { model: "Address", column: "city" },
      }),
    ).toBe(true);
  });

  it("says nothing is personal on a model that holds no person's data", () => {
    expect(
      columnIsPersonal({
        key: "a",
        label: "A",
        type: "money",
        currencyKey: "a",
        source: { model: "EntryPrice", column: "amountMinor" },
      }),
    ).toBe(false);
  });

  it("throws by name for a model the map does not classify — the fail-closed edge", () => {
    expect(() => personalColumnsOf("NotAModel")).toThrow(/does not classify/);
  });

  it("treats a computed column as impersonal — a count is a fact, not an identifier", () => {
    expect(
      columnIsPersonal({ key: "n", label: "N", type: "integer", computed: "how many orders" }),
    ).toBe(false);
  });
});

describe("one status vocabulary, two directions (AC8, D42.1)", () => {
  it("lets an import be PREVIEWED", () => {
    expect(() => assertTransferStatus("IMPORT", "PREVIEWED")).not.toThrow();
  });

  it("refuses PREVIEWED on an export at the write, rather than tolerating a null", () => {
    expect(() => assertTransferStatus("EXPORT", "PREVIEWED")).toThrow(/PREVIEWED is an IMPORT/);
  });

  it.each(["QUEUED", "RUNNING", "READY", "FAILED", "CANCELLED"])(
    "lets both directions be %s — one vocabulary is the point of one table",
    (status) => {
      expect(() => assertTransferStatus("EXPORT", status)).not.toThrow();
      expect(() => assertTransferStatus("IMPORT", status)).not.toThrow();
    },
  );
});

describe("defineExporter — a column's own permission (#758)", () => {
  const amount: ExportColumn = {
    key: "cost",
    label: "Cost",
    type: "money",
    currencyKey: "currency",
    computed: "what it cost",
  };
  const currency: ExportColumn = {
    key: "currency",
    label: "Currency",
    type: "text",
    computed: "the cost's currency",
  };

  it("refuses a permission the catalogue does not declare", () => {
    expect(() =>
      defineExporter(
        draft({ columns: [COLUMN, { ...amount, permission: "inventory_cost.peek" }, currency] }),
      ),
    ).toThrow(/inventory_cost\.peek.*not a declared permission/);
  });

  it("refuses a currency gated more tightly than its amount", () => {
    // Whoever may read the amount must be able to read what it is an amount of.
    expect(() =>
      defineExporter(
        draft({
          columns: [COLUMN, amount, { ...currency, permission: "inventory_cost.view" }],
        }),
      ),
    ).toThrow(/currency column "currency"/);
  });

  it("accepts an amount and its currency gated on the same permission", () => {
    const permission = "inventory_cost.view";
    expect(() =>
      defineExporter(
        draft({ columns: [COLUMN, { ...amount, permission }, { ...currency, permission }] }),
      ),
    ).not.toThrow();
  });
});
