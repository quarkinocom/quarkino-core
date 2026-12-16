import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REFERENCE_EXCEPTIONS,
  classifyReference,
  foreignKeysInSchema,
  referenceKey,
  ruleBreakingReferences,
  type ForeignKey,
} from "../../src/data/models/references.js";
import { FIRST_PARTY_MODULES } from "../../src/modules/index.js";
import {
  KERNEL_TABLE_SCOPE,
  tableScope,
  modelOwner,
} from "../../src/services/authz/scoped-tables.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * D-004's reference rules, held against the schema (M73 T73.1).
 *
 * The decision record lists what the schema does today: the foreign keys that
 * break a rule and are excused, and the kernel tables a tenant-scoped module
 * table may point at with a composite key. Both lists are measured here rather
 * than trusted as typed, in both directions: a new breach fails naming its
 * key, and an excuse or a row whose subject is gone fails too.
 *
 * From T73.3, `db:check` invariant 8 applies the same rules to the migrated
 * database's catalogue; this reads the schema's relation fields, which T73.3's
 * invariant 2 holds equal to the migrations.
 */

const ROOT = join(import.meta.dirname, "../..");
const SCHEMA = readSchemaSources();
const ADR = readFileSync(join(ROOT, "docs/decisions/D-004-data-layer.md"), "utf8");
const DEPENDS_ON = new Map(FIRST_PARTY_MODULES.map((module) => [module.id, module.dependsOn]));
const KEYS = foreignKeysInSchema(SCHEMA);

/** The markdown table under `heading`, as rows of cells, header and rule dropped. */
function tableUnder(heading: string): string[][] {
  const start = ADR.indexOf(`\n${heading}\n`);
  if (start < 0) throw new Error(`D-004 has no "${heading}"`);
  const rest = ADR.slice(start + heading.length + 2);
  const end = rest.search(/\n#{2,3} /);
  const section = end < 0 ? rest : rest.slice(0, end);
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

const show = (keys: readonly ForeignKey[]) =>
  keys.map((key) => `${referenceKey(key)} → ${key.target}`).sort();

describe("the schema's foreign keys against D-004's reference rules", () => {
  it("reads the keys and not the back-relations", () => {
    // Both sides of TranslationJob ↔ Entry are declared; only one holds the key.
    expect(show(KEYS.filter((key) => key.model === "TranslationJob"))).toContain(
      "TranslationJob.entry → Entry",
    );
    expect(KEYS.some((key) => key.model === "Entry" && key.target === "TranslationJob")).toBe(
      false,
    );
  });

  it("owns every model the keys join", () => {
    const unowned = KEYS.flatMap((key) => [key.model, key.target]).filter(
      (model) => modelOwner(model) === undefined,
    );
    expect([...new Set(unowned)]).toEqual([]);
  });

  it("breaks a rule only where D-004 records an exception (D73.7, D73.8)", () => {
    const breaking = show(ruleBreakingReferences(KEYS, modelOwner, DEPENDS_ON));
    const excused = REFERENCE_EXCEPTIONS.map((e) => `${referenceKey(e)} → ${e.target}`).sort();
    // Both directions: a new breach names itself, and an exception whose key
    // has gone (M76 T76.2 removing it) must leave the list with it.
    expect(breaking).toEqual(excused);
  });

  it("classifies each exception under the decision that records it", () => {
    for (const exception of REFERENCE_EXCEPTIONS) {
      const kind = classifyReference(exception, modelOwner, DEPENDS_ON);
      expect([exception.decision, kind]).toEqual(
        exception.decision === "D73.8"
          ? ["D73.8", "kernel-to-module"]
          : ["D73.7", "against-dependency"],
      );
    }
  });

  it("lists in D-004 exactly the exceptions the checks excuse", () => {
    const rows = tableUnder("## Recorded exceptions").map(([key, , decision, , removedBy]) => [
      key,
      decision,
      removedBy,
    ]);
    expect(rows).toEqual(
      REFERENCE_EXCEPTIONS.map((e) => [
        `\`${referenceKey(e)} → ${e.target}\``,
        e.decision,
        e.removedBy,
      ]),
    );
  });
});

describe("the composite-key targets D-004 lists (D73.2 rule 5, T73.4's input)", () => {
  const direct = Object.entries(KERNEL_TABLE_SCOPE)
    .filter(([, scope]) => scope.scope === "organization" && scope.via === null)
    .map(([model]) => model)
    .sort();
  const rows = tableUnder("### The kernel's directly scoped tables");

  it("has a row for each kernel model scoped by its own organization_id, and no other", () => {
    expect(rows.map(([model]) => model!.replaceAll("`", "")).sort()).toEqual(direct);
  });

  it("marks as a target every one a tenant-scoped module table points at today", () => {
    const referenced = new Set(
      KEYS.filter(
        (key) =>
          modelOwner(key.model) !== "kernel" &&
          modelOwner(key.target) === "kernel" &&
          tableScope()[key.model]?.scope === "organization" &&
          direct.includes(key.target),
      ).map((key) => key.target),
    );
    const targets = rows
      .filter(([, target]) => target!.startsWith("yes"))
      .map(([m]) => m!.replaceAll("`", ""));
    expect(targets.sort()).toEqual([...referenced].sort());
  });
});

describe("classifyReference", () => {
  const owners: Record<string, string> = {
    K: "kernel",
    K2: "kernel",
    A: "alpha",
    A2: "alpha",
    B: "beta",
    C: "gamma",
  };
  const ownerOf = (model: string) => owners[model];
  // gamma → beta → alpha: gamma reaches alpha only through beta.
  const graph = new Map<string, readonly string[]>([
    ["alpha", []],
    ["beta", ["alpha"]],
    ["gamma", ["beta"]],
  ]);
  const kind = (model: string, target: string) =>
    classifyReference({ model, field: "f", target }, ownerOf, graph);

  it("tells each direction apart", () => {
    expect([
      kind("K", "K2"),
      kind("A", "A2"),
      kind("A", "K"),
      kind("K", "A"),
      kind("B", "A"),
      kind("C", "A"),
      kind("A", "B"),
      kind("Z", "K"),
    ]).toEqual([
      "within",
      "within",
      "module-to-kernel",
      "kernel-to-module",
      "along-dependency",
      "along-dependency",
      "against-dependency",
      "unowned",
    ]);
  });

  it("reads a key only where the relation names its fields", () => {
    const schema = [
      "model Parent {",
      "  id       String  @id",
      "  children Child[]",
      "}",
      "",
      "model Child {",
      "  id       String @id",
      '  parentId String @map("parent_id")',
      "  parent   Parent @relation(fields: [parentId], references: [id])",
      '  other    Parent? @relation("Other", fields: [otherId], references: [id])',
      "  otherId  String?",
      "}",
    ].join("\n");
    expect(show(foreignKeysInSchema(schema))).toEqual([
      "Child.other → Parent",
      "Child.parent → Parent",
    ]);
  });
});
