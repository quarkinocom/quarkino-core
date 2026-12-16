import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Prisma } from "../../generated/prisma/client.js";
import { scopedQuery } from "../authz/scope.js";
import { defineExporter } from "./define.js";
import {
  assertMayExport,
  resolveExportColumns,
  resolveExportReason,
  resolveExportScope,
  type ExportActor,
} from "./gate.js";
import type { AppError } from "../../utils/app-error.js";
import type { ExportColumn, ExporterDefinition } from "./types.js";
import { composeFirstParty } from "../../../test/helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Scope, permission and personal-column gating (M42 T42.1d).
 *
 * This is the milestone's central control and every assertion here is about a
 * SILENT failure. An over-broad export looks exactly like a correct one until
 * somebody counts the rows; a silently narrowed one looks exactly like a
 * complete one until somebody reconciles against it. So the tests are about
 * what is refused, and about the predicate being the same code the list path
 * runs rather than a second implementation that agrees today.
 */

const PLAIN: ExportColumn = {
  key: "reference",
  label: "Reference",
  type: "text",
  computed: "the row's own reference",
};
const PERSONAL: ExportColumn = {
  key: "email",
  label: "Email",
  type: "text",
  source: { model: "User", column: "email" },
};

/** An exporter with no operator-owner column — the common case. */
const CUSTOMERS: ExporterDefinition = defineExporter({
  key: "test.customers",
  label: "Customers",
  permission: "users.export",
  personalColumnPermission: "users.personal.export",
  fileStem: "customers",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote: "a customer's account is not owned by any operator.",
  },
  columns: [PLAIN, PERSONAL],
  cursorField: "id",
  page: async () => ({ rows: [], nextCursor: null }),
  count: async () => 0,
});

/** An exporter over a model that DOES carry an operator-owner column. */
const ARTICLES: ExporterDefinition = defineExporter({
  key: "test.articles",
  label: "Articles",
  permission: "content_types.export",
  fileStem: "articles",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  scope: {
    model: "Entry",
    listPermission: "content_types.list",
    owner: { field: "authorId", column: Prisma.raw('"author_id"') },
  },
  columns: [PLAIN],
  cursorField: "id",
  page: async () => ({ rows: [], nextCursor: null }),
  count: async () => 0,
});

function actor(grants: string[]): ExportActor {
  return { id: "adm_1", organizationId: "org_1", grants };
}

/** A resolved scope, for the column tests — which are not about scoping. */
const SCOPE = resolveExportScope(CUSTOMERS, actor(["users.list"]));

/**
 * Assert the refusal by its CATALOG KEY, not by its English text.
 *
 * `AppError.message` is the untranslated default — the handler resolves
 * `messageKey` for the request's locale — so matching on prose would assert
 * the fallback and would keep passing if the key were wrong. The key is the
 * contract; the sentence is a rendering of it.
 */
async function expectRefusal(
  run: () => unknown,
  messageKey: string,
  status: number,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect((error as AppError).messageKey).toBe(messageKey);
    expect((error as AppError).statusCode).toBe(status);
    return;
  }
  throw new Error(`expected a refusal with messageKey "${messageKey}", but nothing was thrown`);
}

describe("may this operator export this at all (AC2)", () => {
  it("refuses one without the exporter's permission — as an unknown key is refused", async () => {
    // 🔴 404, not 403 (#1004's rule). `exporterCatalog` publishes only the
    // exporters the caller's grants cover, so a distinguishable refusal here
    // would recover the withheld set one key at a time — and two of this
    // function's own callers had already worked around that locally, one by
    // catching this error and rethrowing a 404.
    await expectRefusal(
      () => assertMayExport(CUSTOMERS, actor(["users.list"])),
      "transfer.unknown_definition",
      404,
    );
  });

  it("allows one who holds it", () => {
    expect(() => assertMayExport(CUSTOMERS, actor(["users.export"]))).not.toThrow();
  });

  it("keeps 'may not export' separate from 'may export nothing'", () => {
    // Collapsing the two would turn a refusal into an empty file, and an empty
    // file reports success for an export that was never permitted.
    const holder = actor(["users.export"]);
    expect(() => assertMayExport(CUSTOMERS, holder)).not.toThrow();
    expect(() => resolveExportScope(CUSTOMERS, holder)).toThrow();
  });
});

describe("the scope is the list path's, not a second implementation (AC1, AC5)", () => {
  it.each([
    ["an unscoped grant", ["users.list"], "all"],
    ["an all-organisations grant", ["users.list:all_orgs"], "all"],
  ])("resolves %s the way scopedQuery does", (_label, grants, expected) => {
    const who = actor(grants);
    const mine = resolveExportScope(CUSTOMERS, who);
    const theirs = scopedQuery(
      who.grants,
      "users.list",
      "id",
      Prisma.raw('"id"'),
      who.id,
      who.organizationId,
    );

    expect(mine.scope).toBe(expected);
    expect(mine.orgScope).toBe(theirs.orgScope);
    // The RECORD half is byte-for-byte what `scopedQuery` produced. A parallel
    // implementation that agrees today is how the file and the grid come to
    // disagree later, and the disagreement is found by whoever counts rows
    // rather than by a reviewer.
    //
    // The ORGANISATION half is compared separately below, because `User` is
    // `global_()` — an account belongs to the instance, not a tenant — and the
    // gate drops a predicate the table has no column for.
    const { organizationId: _dropped, ...record } = theirs.where as { organizationId?: string };
    expect(mine.where).toEqual(record);
  });

  it("narrows an :own grant to the operator's own rows, over the declared owner column", () => {
    const who = actor(["content_types.list:own"]);
    const resolved = resolveExportScope(ARTICLES, who);
    expect(resolved.scope).toBe("own");
    expect(resolved.where).toEqual({ authorId: who.id, organizationId: who.organizationId });
  });

  it("narrows an ORGANISATION-scoped model to the acting organisation", () => {
    expect(resolveExportScope(ARTICLES, actor(["content_types.list"])).where).toEqual({
      organizationId: "org_1",
    });
    expect(resolveExportScope(ARTICLES, actor(["content_types.list:all_orgs"])).where).toEqual({});
  });

  /**
   * The narrowing an exporter must NOT apply, and the reason it is derived.
   *
   * `scopedQuery` adds an `organizationId` predicate unconditionally, which is
   * right for the models it was written for. `User` is `global_()` in
   * `scoped-tables.ts` — an account is the instance's, not a tenant's — and a
   * customer export carrying that predicate names a column `users` does not
   * have and fails every run. Reading the answer from the map that already
   * decides it everywhere else is what stops an exporter holding a different
   * opinion about who owns a row.
   */
  it("applies no organisation predicate to a model the instance owns", () => {
    expect(resolveExportScope(CUSTOMERS, actor(["users.list"])).where).toEqual({});
    expect(resolveExportScope(CUSTOMERS, actor(["users.list:all_orgs"])).where).toEqual({});
  });

  it("refuses an :own grant on an exporter with no owner column, rather than widening it", async () => {
    // Widening would hand an `:own` holder the whole instance, which is the
    // largest possible version of the mistake this file exists to prevent.
    await expectRefusal(
      () => resolveExportScope(CUSTOMERS, actor(["users.list:own"])),
      "transfer.export_scope_unsupported",
      403,
    );
  });

  it("refuses a caller with no list scope at all, rather than serving a header row", async () => {
    await expectRefusal(
      () => resolveExportScope(CUSTOMERS, actor(["users.export"])),
      "transfer.export_forbidden",
      403,
    );
  });
});

/**
 * The structural half of AC5.
 *
 * A runtime test proves the two agree for the cases it thought of. What stops
 * the export path drifting from the list path is that the export path cannot
 * express a narrowing of its own — so this reads the source and refuses one,
 * on the `policy-enforcement-meta` precedent already in this codebase.
 */
describe("the export service cannot build a narrowing of its own (AC5)", () => {
  const DIRECTORY = import.meta.dirname;

  function sources(): { name: string; text: string }[] {
    return readdirSync(DIRECTORY)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => ({ name, text: readFileSync(join(DIRECTORY, name), "utf8") }));
  }

  it("resolves scope in exactly one file, and that file calls the shared helper", () => {
    const callers = sources().filter(({ text }) => /\bscopedQuery\s*\(/.test(text));
    expect(
      callers.map(({ name }) => name),
      "Scope must be resolved in gate.ts alone. A second caller is a second " +
        "place to remember when the narrowing changes.",
    ).toEqual(["gate.ts"]);
  });

  it("has no file reaching for a narrowing helper of its own", () => {
    // `whereForOrg` / `sqlForOrg` are how a read is narrowed to an
    // organisation. `gate.ts` gets them through `scopedQuery`, which applies
    // BOTH narrowings as a pair; a second caller here would be applying one of
    // them alone, which is the exact defect `ScopedQuery` exists to make
    // impossible.
    //
    // Note what this does NOT flag, deliberately: `organizationId:` on a job
    // CREATE. Stamping a new row with the organisation it belongs to is a
    // write, not a narrowing, and an earlier version of this rule flagged it —
    // a false positive that would have taught the next author to work around
    // the test rather than to keep the property.
    const offenders = sources().filter(
      ({ name, text }) => name !== "gate.ts" && /\b(whereForOrg|sqlForOrg)\s*\(/.test(text),
    );
    expect(
      offenders.map(({ name }) => name),
      "An export that narrows a read itself has stopped honouring whatever the " +
        "list path does — which is how an over-broad export happens in practice.",
    ).toEqual([]);
  });
});

describe("the personal-column gate refuses rather than narrows (AC3, D42.4)", () => {
  const may = true;
  const mayNot = false;

  it("refuses an EXPLICIT request for a personal column without the capability", async () => {
    await expectRefusal(
      () =>
        resolveExportColumns(
          CUSTOMERS,
          actor(["users.export"]),
          ["reference", "email"],
          mayNot,
          {},
          SCOPE,
        ),
      "transfer.personal_columns_refused",
      403,
    );
  });

  /**
   * ⚠️ This assertion INVERTED in M57 T57.7, and the inversion is the decision.
   *
   * M42 wrote it as "in the order asked", which made the caller's typing order
   * part of the file's contract. T57.7 AC1 replaced that with ONE file order
   * always — the exporter's — because a preset and a hand-typed request naming
   * the same three columns would otherwise produce files with different
   * headers, and a downstream reader that indexes by position breaks on
   * whichever one it did not see first.
   *
   * So the request is a SET of keys, and `gate.ts` filters the exporter's own
   * list by it. `email` precedes `reference` in `CUSTOMERS` below, and asking
   * for them the other way round does not move them.
   */
  it("gives an explicit request the exporter's file order, not the order asked", async () => {
    const { columns } = await resolveExportColumns(
      CUSTOMERS,
      actor(["users.export"]),
      ["email", "reference"],
      may,
      {},
      SCOPE,
    );
    expect(columns.map((c) => c.key)).toEqual(["reference", "email"]);
  });

  /**
   * The default is not a request.
   *
   * Refusing it would make the ordinary export unusable for everybody without
   * the second permission, which is most people — so the absence of a column
   * list yields the impersonal set rather than a 403. The distinction is the
   * one AC3 turns on: an operator who ASKED is told no, and one who asked for
   * nothing in particular gets what they may have.
   */
  it("drops personal columns from the DEFAULT set rather than refusing it", async () => {
    const { columns, includesPersonal } = await resolveExportColumns(
      CUSTOMERS,
      actor(["users.export"]),
      null,
      mayNot,
      {},
      SCOPE,
    );
    expect(columns.map((c) => c.key)).toEqual(["reference"]);
    expect(includesPersonal).toBe(false);
  });

  it("includes them in the default set for a holder of the capability", async () => {
    const { columns, includesPersonal } = await resolveExportColumns(
      CUSTOMERS,
      actor(["users.export"]),
      null,
      may,
      {},
      SCOPE,
    );
    expect(columns.map((c) => c.key)).toEqual(["reference", "email"]);
    expect(includesPersonal).toBe(true);
  });

  it("refuses a column this exporter does not have, naming it", async () => {
    await expectRefusal(
      () => resolveExportColumns(CUSTOMERS, actor(["users.export"]), ["nope"], may, {}, SCOPE),
      "transfer.unknown_column",
      400,
    );
  });
});

describe("a personal export states a reason; an ordinary one does not (D42.4)", () => {
  it("requires a reason when personal columns are included", async () => {
    await expectRefusal(() => resolveExportReason(true, null), "transfer.reason_required", 400);
    await expectRefusal(() => resolveExportReason(true, "   "), "transfer.reason_required", 400);
  });

  it("records the reason, trimmed", () => {
    expect(resolveExportReason(true, "  audit request 2026-14  ")).toBe("audit request 2026-14");
  });

  it("refuses a reason where none is required, rather than storing one nobody reads", async () => {
    // A field that is sometimes recorded and sometimes silently dropped is a
    // field nobody can rely on when a supervisory authority asks.
    await expectRefusal(
      () => resolveExportReason(false, "because"),
      "transfer.reason_not_required",
      400,
    );
  });

  it("takes no reason for an ordinary export", () => {
    expect(resolveExportReason(false, null)).toBeNull();
  });
});

describe("a column gated on its own permission (#758)", () => {
  /** The cost of stock: nobody's personal data, and still not everybody's. */
  const COSTED: ExporterDefinition = defineExporter({
    key: "test.costed",
    label: "Costed",
    permission: "inventory.export",
    fileStem: "costed",
    filterSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: {
      model: "StockMovement",
      listPermission: "inventory.list",
      ownerNote: "a movement's actor recorded it; nobody owns it.",
    },
    columns: [
      { key: "quantity", label: "Quantity", type: "integer", computed: "the count" },
      {
        key: "cost",
        label: "Cost",
        type: "money",
        currencyKey: "currency",
        computed: "what it cost",
        permission: "inventory_cost.view",
      },
      {
        key: "currency",
        label: "Currency",
        type: "text",
        computed: "the cost's currency",
        permission: "inventory_cost.view",
      },
    ],
    cursorField: "id",
    page: async () => ({ rows: [], nextCursor: null }),
    count: async () => 0,
  });
  const scope = resolveExportScope(COSTED, actor(["inventory.list"]));
  const without = actor(["inventory.export", "inventory.list"]);
  const holding = actor(["inventory.export", "inventory.list", "inventory_cost.view"]);

  it("is left out of the DEFAULT file of an operator without it", async () => {
    const { columns } = await resolveExportColumns(COSTED, without, null, false, {}, scope);
    expect(columns.map((c) => c.key)).toEqual(["quantity"]);
  });

  it("is in the default file of one who holds it", async () => {
    const { columns } = await resolveExportColumns(COSTED, holding, null, false, {}, scope);
    expect(columns.map((c) => c.key)).toEqual(["quantity", "cost", "currency"]);
  });

  it("is REFUSED, not dropped, when asked for by name without it", async () => {
    await expectRefusal(
      () => resolveExportColumns(COSTED, without, ["quantity", "cost"], false, {}, scope),
      "transfer.column_forbidden",
      403,
    );
  });

  it("is served when asked for by one who holds it", async () => {
    const { columns } = await resolveExportColumns(
      COSTED,
      holding,
      ["cost", "currency"],
      false,
      {},
      scope,
    );
    expect(columns.map((c) => c.key)).toEqual(["cost", "currency"]);
  });
});
