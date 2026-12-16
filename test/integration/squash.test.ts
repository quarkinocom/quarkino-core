import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASELINE, buildBaseline } from "../../scripts/db/squash/build.js";
import {
  describeDifferences,
  type CatalogueComparison,
} from "../../scripts/db/squash/catalogue.js";
import { assertSquashDatabase, squashUrls } from "../../scripts/db/squash/guard.js";
import { buildDatabase, compareSchemas, verifySquash } from "../../scripts/db/squash/verify.js";
import { drop } from "../../scripts/db-check/database.js";

/**
 * The squash tool over a fixture (M73 T73.5): a three-migration chain and a
 * one-model schema holding one of every object the diff cannot write — a
 * function, a trigger, a CHECK, a partial and an expression index, a
 * generated column, a unique index `NULLS NOT DISTINCT`, a NOT NULL list, an
 * enum value added out of order, and a column added after the others.
 *
 * The build must reproduce each (AC1), twice to the byte (AC6); and the
 * comparison must name each when the baseline loses it (AC2, AC9, AC10).
 * The full chain is the merge request's evidence, not this file's.
 */

const REPO = join(import.meta.dirname, "../..");
const urls = squashUrls({
  SQUASH_DATABASE_URL: process.env.DATABASE_URL,
  DATABASE_URL: process.env.DATABASE_URL,
});

const CHAIN: [string, string][] = [
  [
    "20260101000000_init",
    `CREATE TYPE "squash_probe_state" AS ENUM ('OPEN', 'CLOSED');

CREATE TABLE "squash_probes" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "group_id" TEXT,
    "rank" INTEGER NOT NULL DEFAULT 0,
    "data" JSONB NOT NULL DEFAULT '{}',
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "state" "squash_probe_state" NOT NULL DEFAULT 'OPEN',
    "derived" TEXT GENERATED ALWAYS AS (data ->> 'derived') STORED,
    CONSTRAINT "squash_probes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "squash_probes_kind_group_id_key" ON "squash_probes"("kind", "group_id") NULLS NOT DISTINCT;
`,
  ],
  [
    "20260101000100_archived_state",
    `ALTER TYPE "squash_probe_state" ADD VALUE 'ARCHIVED' BEFORE 'CLOSED';\n`,
  ],
  [
    "20260101000200_raw_objects",
    `ALTER TABLE "squash_probes" ADD COLUMN "label" TEXT;

CREATE FUNCTION squash_probes_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.rank := NEW.rank + 1;
  RETURN NEW;
END
$$;

CREATE FUNCTION squash_probe_weight(value integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT value * 2 $$;

CREATE TRIGGER squash_probes_touch BEFORE UPDATE ON "squash_probes"
  FOR EACH ROW EXECUTE FUNCTION squash_probes_touch();

ALTER TABLE "squash_probes" ADD CONSTRAINT "squash_probes_rank_check" CHECK (rank >= 0);

CREATE INDEX "squash_probes_open_idx" ON "squash_probes"("kind") WHERE state = 'OPEN';

CREATE INDEX "squash_probes_brand_idx" ON "squash_probes"((data ->> 'brand'));
`,
  ],
];

const SCHEMA = `datasource db {
  provider = "postgresql"
}

enum SquashProbeState {
  OPEN
  CLOSED
  ARCHIVED

  @@map("squash_probe_state")
}

model SquashProbe {
  id      String           @id
  kind    String
  label   String?
  groupId String?          @map("group_id")
  rank    Int              @default(0)
  data    Json             @default("{}")
  tags    String[]         @default([])
  state   SquashProbeState @default(OPEN)
  derived String?

  @@unique([kind, groupId])
  @@map("squash_probes")
}
`;

let root: string;
let chain: string;
let schema: string;
let baseline: string;

function folder(name: string, migrations: [string, string][]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');
  for (const [migration, sql] of migrations) {
    mkdirSync(join(dir, migration));
    writeFileSync(join(dir, migration, "migration.sql"), sql);
  }
  return dir;
}

const build = (out: string) =>
  buildBaseline({ chain, schema, out: join(root, out), urls, log: () => {} });

beforeAll(async () => {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  root = mkdtempSync(join(REPO, "test/tmp/squash-it-"));
  chain = folder("chain", CHAIN);
  schema = join(root, "schema");
  mkdirSync(schema);
  writeFileSync(join(schema, "schema.prisma"), SCHEMA);
  baseline = (await build("out-1")).sql;
  // A, the chain's database, once: each sabotage below rebuilds only B.
  await buildDatabase(urls.a, chain);
}, 120_000);

afterAll(async () => {
  await drop(urls.a, assertSquashDatabase);
  await drop(urls.b, assertSquashDatabase);
  rmSync(root, { recursive: true, force: true });
});

/** B built from `sql` as its only migration, compared with A. */
async function compareWith(name: string, sql: string): Promise<CatalogueComparison> {
  await buildDatabase(urls.b, folder(name, [[BASELINE, sql]]));
  return compareSchemas(urls.a, urls.b);
}

/** The baseline with one statement taken out; the statement must be there to take. */
function without(statement: RegExp): string {
  expect(baseline).toMatch(statement);
  return baseline.replace(statement, "");
}

describe("squash:build over the fixture", () => {
  it("reproduces every object the diff cannot write, and says what it wrote (AC1)", () => {
    for (const piece of [
      /^CREATE OR REPLACE FUNCTION public\.squash_probes_touch\(\)/m,
      /^CREATE OR REPLACE FUNCTION public\.squash_probe_weight\(value integer\)/m,
      /^CREATE TRIGGER squash_probes_touch /m,
      /^ALTER TABLE "squash_probes" ADD CONSTRAINT "squash_probes_rank_check" CHECK/m,
      /^CREATE INDEX squash_probes_open_idx .* WHERE /m,
      /^CREATE INDEX squash_probes_brand_idx /m,
      /^ALTER TABLE "squash_probes" ADD COLUMN "derived" text GENERATED ALWAYS AS/m,
      /^CREATE UNIQUE INDEX squash_probes_kind_group_id_key .* NULLS NOT DISTINCT;$/m,
      /^ALTER TABLE "squash_probes" ALTER COLUMN "tags" SET NOT NULL;$/m,
      /^CREATE TYPE "squash_probe_state" AS ENUM \('OPEN', 'ARCHIVED', 'CLOSED'\);$/m,
    ]) {
      expect(baseline).toMatch(piece);
    }
    // No data section: nothing inserts.
    expect(baseline).not.toMatch(/^\s*INSERT\b/im);
  });

  it("writes the same bytes twice (AC6)", async () => {
    expect((await build("out-2")).sql).toBe(baseline);
    expect(readFileSync(join(root, "out-2", BASELINE, "migration.sql"), "utf8")).toBe(baseline);
    // 11.9 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);
});

describe("squash:verify over the fixture", () => {
  it("finds the baseline's database identical to the chain's, column order aside (AC1, AC10)", async () => {
    const report = await verifySquash({
      chain,
      baseline: join(root, "out-1"),
      urls,
      reference: false,
      log: () => {},
    });
    expect(describeDifferences(report.schema)).toEqual([]);
    expect(report.identical).toBe(true);
    // `label` was added last by the chain and is declared third by the schema.
    expect(report.schema.columnOrder).toEqual(["squash_probes"]);
    const counts = Object.fromEntries(report.schema.classes.map((c) => [c.class, [c.a, c.b]]));
    expect(counts).toMatchObject({
      functions: [2, 2],
      triggers: [1, 1],
      checks: [1, 1],
      "partial indexes": [1, 1],
      "expression indexes": [1, 1],
      "generated columns": [1, 1],
    });
    // verifySquash dropped both; the sabotages need A back.
    await buildDatabase(urls.a, chain);
  }, 120_000);
});

describe("verify names what a baseline lost (AC2, AC9, AC10)", () => {
  const cases: [string, RegExp, string[]][] = [
    [
      "a trigger",
      /^CREATE TRIGGER squash_probes_touch .*;\n/m,
      ["triggers: squash_probes.squash_probes_touch is only in A (the chain)"],
    ],
    [
      "a function",
      /^CREATE OR REPLACE FUNCTION public\.squash_probe_weight[\s\S]*?\$function\$;\n/m,
      ["functions: squash_probe_weight(value integer) is only in A (the chain)"],
    ],
    [
      "a CHECK",
      /^ALTER TABLE "squash_probes" ADD CONSTRAINT "squash_probes_rank_check" .*;\n/m,
      ["checks: squash_probes.squash_probes_rank_check is only in A (the chain)"],
    ],
    [
      "a partial index",
      /^CREATE INDEX squash_probes_open_idx .*;\n/m,
      [
        "indexes: squash_probes_open_idx is only in A (the chain)",
        "partial indexes: squash_probes_open_idx is only in A (the chain)",
      ],
    ],
    [
      "an expression index",
      /^CREATE INDEX squash_probes_brand_idx .*;\n/m,
      [
        "indexes: squash_probes_brand_idx is only in A (the chain)",
        "expression indexes: squash_probes_brand_idx is only in A (the chain)",
      ],
    ],
    [
      "a generated column",
      /^ALTER TABLE "squash_probes" DROP COLUMN "derived";\n.*\n/m,
      [
        "columns: squash_probes.derived differs",
        "generated columns: squash_probes.derived is only in A (the chain)",
      ],
    ],
    [
      "NULLS NOT DISTINCT, under the same name",
      /^DROP INDEX "squash_probes_kind_group_id_key";\n.*\n/m,
      ["indexes: squash_probes_kind_group_id_key differs"],
    ],
  ];

  for (const [what, statement, named] of cases) {
    it(`fails naming ${what}`, async () => {
      const comparison = await compareWith(`lost-${what.replace(/\W+/g, "-")}`, without(statement));
      expect(comparison.identical).toBe(false);
      expect(describeDifferences(comparison).map((line) => line.split("\n")[0])).toEqual(named);
    }, 60_000);
  }

  it("fails naming an enum whose labels are in the schema's order, not the chain's", async () => {
    const schemaOrder = baseline.replace(
      "('OPEN', 'ARCHIVED', 'CLOSED')",
      "('OPEN', 'CLOSED', 'ARCHIVED')",
    );
    expect(schemaOrder).not.toBe(baseline);
    const comparison = await compareWith("enum-order", schemaOrder);
    expect(describeDifferences(comparison).map((line) => line.split("\n")[0])).toEqual([
      "enums: squash_probe_state differs",
    ]);
  }, 60_000);
});

describe("🔒 the guard, before any connection (AC5)", () => {
  it("refuses the development database's name, on a server nothing listens on", async () => {
    // Port 1: a connection attempt would fail with ECONNREFUSED, not "refusing".
    const development = "postgresql://nobody@127.0.0.1:1/quarkino_core";
    await expect(
      buildBaseline({
        chain,
        schema,
        out: join(root, "never"),
        urls: { a: development, b: urls.b },
        log: () => {},
      }),
    ).rejects.toThrow(/squash: refusing "quarkino_core"/);
    await expect(
      verifySquash({ chain, baseline: chain, urls: { a: urls.a, b: development }, log: () => {} }),
    ).rejects.toThrow(/squash: refusing "quarkino_core"/);
  });
});
