import { describe, expect, it } from "vitest";
import {
  contractByTable,
  readContract,
  renderDataContract,
} from "../../scripts/data-contract/contract.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";
import { modelOwner } from "../../src/services/authz/scoped-tables.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The data contract (M73 T73.4): the kernel columns a module may point a
 * foreign key at, read from `/// @contract` annotations. The page itself is the
 * gate's `gen:data-contract:check`; this is the reader, and the schema held to
 * it.
 */

const SOURCE = [
  "model Account {",
  "  /// @contract The key a module's row about an account points at.",
  "  id             String @id",
  "  /// Only a comment.",
  "  name           String",
  "  /// A first line.",
  "  /// @contract With `id`, the composite key.",
  '  organizationId String @map("organization_id")',
  "",
  "  @@unique([organizationId, id])",
  '  @@map("accounts")',
  "}",
  "",
  "model Unscoped {",
  "  /// @contract The key.",
  "  id             String @id",
  '  organizationId String @map("organization_id")',
  '  @@map("unscoped")',
  "}",
  "",
  "model Ledger {",
  "  /// @contract A module does not publish one.",
  "  id String @id",
  '  @@map("commerce_ledgers")',
  "}",
].join("\n");
const owner = (model: string) =>
  ({ Account: "kernel", Unscoped: "kernel", Ledger: "commerce" })[model];

describe("reading the contract", () => {
  it("takes each annotated field, with its table, column, type and reason", () => {
    expect(readContract(SOURCE, owner).columns).toEqual([
      {
        model: "Account",
        table: "accounts",
        field: "id",
        column: "id",
        type: "String",
        why: "The key a module's row about an account points at.",
      },
      {
        model: "Account",
        table: "accounts",
        field: "organizationId",
        column: "organization_id",
        type: "String",
        why: "With `id`, the composite key.",
      },
      {
        model: "Unscoped",
        table: "unscoped",
        field: "id",
        column: "id",
        type: "String",
        why: "The key.",
      },
    ]);
  });

  it("names a composite-key target only where the pair is in the contract AND unique", () => {
    // `Unscoped` has the column but neither the annotation nor the constraint.
    expect(readContract(SOURCE, owner).compositeTargets).toEqual(["accounts"]);
    const withoutUnique = SOURCE.replace("  @@unique([organizationId, id])\n", "");
    expect(readContract(withoutUnique, owner).compositeTargets).toEqual([]);
  });

  it("refuses an annotation on a model a module owns, naming it (AC6)", () => {
    const contract = readContract(SOURCE, owner);
    expect(contract.refused).toEqual(["Ledger.id"]);
    expect(contract.columns.map((column) => column.model)).not.toContain("Ledger");
  });

  it("indexes the columns by table, for db:check", () => {
    expect(contractByTable(readContract(SOURCE, owner))).toEqual(
      new Map([
        ["accounts", new Set(["id", "organization_id"])],
        ["unscoped", new Set(["id"])],
      ]),
    );
  });

  it("renders a row per column, and the composite targets", () => {
    const page = renderDataContract(readContract(SOURCE, owner));
    expect(page).toContain("| `accounts` | `Account` | `organization_id` | `String` |");
    expect(page).toMatch(/## Composite-key targets[\s\S]*^- `accounts`$/m);
    expect(page).not.toContain("commerce_ledgers");
  });
});

describe("the schema's contract", () => {
  const source = readSchemaSources();
  const contract = readContract(source, modelOwner);

  it("has no annotation on a module's model", () => {
    expect(contract.refused).toEqual([]);
  });

  it("publishes every kernel column a module's model points at today", () => {
    // Cross-checked against the relations themselves, not a list: a module
    // relation to a kernel column outside the contract is the migration
    // `db:check` would flag once the module's tables live in its own folder.
    const published = new Set(contract.columns.map((column) => `${column.model}.${column.field}`));
    const outside: string[] = [];
    let seen = 0;
    for (const [, model, body] of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      if (modelOwner(model!) === "kernel") continue;
      for (const [, field, target, references] of body!.matchAll(
        /^\s+(\w+)\s+(\w+)\??\s+@relation\([^)]*\breferences:\s*\[([^\]]*)\]/gm,
      )) {
        if (modelOwner(target!) !== "kernel") continue;
        for (const column of references!.split(",").map((name) => name.trim())) {
          seen += 1;
          if (!published.has(`${target}.${column}`))
            outside.push(`${model}.${field} → ${target}.${column}`);
        }
      }
    }
    expect(seen, "the scan matched no module → kernel relation").toBeGreaterThan(50);
    expect(outside).toEqual([]);
  });

  it("makes assets a composite-key target (the unique constraint's migration)", () => {
    expect(contract.compositeTargets).toContain("assets");
  });
});
