import { describe, expect, it } from "vitest";
import {
  CLASSES,
  compareCatalogues,
  type Catalogue,
  type ColumnDetail,
  type ObjectClass,
} from "../../scripts/db/squash/catalogue.js";
import {
  SQUASH_DATABASE,
  assertSquashDatabase,
  squashUrls,
} from "../../scripts/db/squash/guard.js";
import {
  columnSection,
  objectSection,
  renderGroups,
  withChainEnumOrder,
} from "../../scripts/db/squash/raw-section.js";

/**
 * The baseline's raw section, over hand-built catalogues (M73 T73.5 ST3), and
 * the squash's guard (AC5). The integration file builds real databases.
 */

type Parts = Omit<Partial<Record<ObjectClass, Record<string, string>>>, "columns"> & {
  columns?: Record<string, Partial<ColumnDetail>>;
};

function detail(key: string, part: Partial<ColumnDetail>): ColumnDetail {
  const [table, column] = key.split(".") as [string, string];
  return {
    table,
    column,
    type: "text",
    notnull: false,
    def: null,
    generated: false,
    identity: "",
    collation: null,
    ...part,
  };
}

function catalogue(parts: Parts = {}): Catalogue {
  const out = Object.fromEntries(
    CLASSES.map((name) => [name, new Map<string, string>()]),
  ) as unknown as Catalogue;
  for (const name of CLASSES) {
    if (name === "columns") continue;
    for (const [key, def] of Object.entries(parts[name] ?? {})) out[name].set(key, def);
  }
  out.columnDetails = new Map();
  out.columnOrder = new Map();
  for (const [key, part] of Object.entries(parts.columns ?? {})) {
    const column = detail(key, part);
    out.columnDetails.set(key, column);
    out.columns.set(
      key,
      `${column.type}${column.notnull ? " NOT NULL" : ""}${column.generated ? ` GENERATED ${column.def}` : column.def ? ` DEFAULT ${column.def}` : ""}`,
    );
    out.tables.set(column.table, "r");
    out.columnOrder.set(column.table, [
      ...(out.columnOrder.get(column.table) ?? []),
      column.column,
    ]);
  }
  return out;
}

describe("the enums, in the chain's order (AC10)", () => {
  const diff = [
    `CREATE TYPE "state" AS ENUM ('OPEN', 'CLOSED', 'ARCHIVED');`,
    `CREATE TYPE "kind" AS ENUM ('A', 'B');`,
  ].join("\n");

  it("rewrites a type whose labels the chain ordered differently, and leaves the rest", () => {
    const chain = catalogue({ enums: { state: "'OPEN', 'ARCHIVED', 'CLOSED'", kind: "'A', 'B'" } });
    expect(withChainEnumOrder(diff, chain)).toEqual({
      sql: [
        `CREATE TYPE "state" AS ENUM ('OPEN', 'ARCHIVED', 'CLOSED');`,
        `CREATE TYPE "kind" AS ENUM ('A', 'B');`,
      ].join("\n"),
      reordered: ["state"],
      unhandled: [],
    });
  });

  it("refuses a type whose LABELS differ, not only their order", () => {
    const chain = catalogue({ enums: { state: "'OPEN', 'CLOSED'", kind: "'A', 'B'" } });
    expect(withChainEnumOrder(diff, chain).unhandled).toEqual([
      "enums: state has other labels in the schema than in the chain",
    ]);
  });
});

describe("the first pass: columns", () => {
  it("sets NOT NULL and a default the diff did not write, and makes a column generated", () => {
    const chain = catalogue({
      columns: {
        "zones.codes": { type: "text[]", notnull: true, def: "'{}'::text[]" },
        "entries.flag": { generated: true, def: "(data ->> 'flag'::text)" },
        "entries.id": { notnull: true },
      },
    });
    const schema = catalogue({
      columns: {
        "zones.codes": { type: "text[]", def: "ARRAY[]::text[]" },
        "entries.flag": {},
        "entries.id": { notnull: true },
      },
    });
    const section = columnSection(chain, schema);
    expect(section.unhandled).toEqual([]);
    expect(section.groups[0]!.statements).toEqual([
      `ALTER TABLE "entries" DROP COLUMN "flag";`,
      `ALTER TABLE "entries" ADD COLUMN "flag" text GENERATED ALWAYS AS ((data ->> 'flag'::text)) STORED;`,
      `ALTER TABLE "zones" ALTER COLUMN "codes" SET DEFAULT '{}'::text[];`,
      `ALTER TABLE "zones" ALTER COLUMN "codes" SET NOT NULL;`,
    ]);
  });

  it("refuses what it cannot reproduce: another type, a column only one side has", () => {
    const chain = catalogue({ columns: { "t.a": { type: "integer" }, "t.b": {} } });
    const schema = catalogue({ columns: { "t.a": { type: "bigint" }, "t.c": {} } });
    expect(columnSection(chain, schema).unhandled.map((line) => line.split("\n")[0])).toEqual([
      "columns: t.a differs in a way the build does not reproduce",
      "columns: t.b is only in the chain",
      "columns: t.c is only in the schema",
    ]);
  });
});

describe("the second pass: functions, indexes, constraints, triggers", () => {
  const fn =
    "CREATE OR REPLACE FUNCTION public.touch()\n RETURNS trigger\n LANGUAGE plpgsql\nAS $function$ BEGIN RETURN NEW; END $function$\n";
  const chain = catalogue({
    functions: { "touch()": fn },
    indexes: {
      probes_open_idx:
        "CREATE INDEX probes_open_idx ON public.probes USING btree (kind) WHERE (open)",
      probes_kind_key:
        "CREATE UNIQUE INDEX probes_kind_key ON public.probes USING btree (kind) NULLS NOT DISTINCT",
      groups_id_form_key:
        "CREATE UNIQUE INDEX groups_id_form_key ON public.groups USING btree (id, form)",
    },
    "unique constraints": { "groups.groups_id_form_key": "UNIQUE (id, form)" },
    checks: { "probes.probes_rank_check": "CHECK ((rank >= 0))" },
    triggers: {
      "probes.probes_touch":
        "CREATE TRIGGER probes_touch BEFORE UPDATE ON public.probes FOR EACH ROW EXECUTE FUNCTION touch() [enabled D]",
    },
  });
  const schema = catalogue({
    indexes: {
      probes_kind_key: "CREATE UNIQUE INDEX probes_kind_key ON public.probes USING btree (kind)",
      groups_id_form_key:
        "CREATE UNIQUE INDEX groups_id_form_key ON public.groups USING btree (id, form)",
    },
  });

  it("writes each missing or changed object from the chain's definition, in dependency order", () => {
    const section = objectSection(chain, schema);
    expect(section.unhandled).toEqual([]);
    expect(renderGroups(section.groups)).toBe(
      [
        "-- Functions",
        `${fn.trimEnd()};`,
        "",
        "-- Indexes the schema cannot describe: partial, expression, operator class, NULLS NOT DISTINCT",
        'DROP INDEX "probes_kind_key";',
        "CREATE UNIQUE INDEX probes_kind_key ON public.probes USING btree (kind) NULLS NOT DISTINCT;",
        "CREATE INDEX probes_open_idx ON public.probes USING btree (kind) WHERE (open);",
        "",
        "-- Constraints: CHECKs, and a unique index the chain made a constraint",
        'ALTER TABLE "groups" ADD CONSTRAINT "groups_id_form_key" UNIQUE USING INDEX "groups_id_form_key";',
        'ALTER TABLE "probes" ADD CONSTRAINT "probes_rank_check" CHECK ((rank >= 0));',
        "",
        "-- Triggers",
        "CREATE TRIGGER probes_touch BEFORE UPDATE ON public.probes FOR EACH ROW EXECUTE FUNCTION touch();",
        'ALTER TABLE "probes" DISABLE TRIGGER "probes_touch";',
      ].join("\n"),
    );
  });

  it("writes nothing when the two agree", () => {
    expect(objectSection(chain, chain)).toEqual({
      groups: expect.any(Array),
      unhandled: [],
    });
    expect(renderGroups(objectSection(chain, chain).groups)).toBe("");
  });

  it("refuses an object only the schema has, and a class it does not write", () => {
    const extra = catalogue({
      indexes: { stray_idx: "CREATE INDEX stray_idx ON public.t USING btree (a)" },
      views: { v: "v SELECT 1" },
    });
    expect(objectSection(catalogue({ views: { v: "v SELECT 2" } }), extra).unhandled).toEqual([
      "indexes: stray_idx is only in the schema",
      "views: v differs, and the build does not write one",
    ]);
  });
});

describe("comparing two catalogues", () => {
  it("reports a column order difference without calling it one (AC10)", () => {
    const left = catalogue({ columns: { "t.a": {}, "t.b": {} } });
    const right = catalogue({ columns: { "t.b": {}, "t.a": {} } });
    const comparison = compareCatalogues(left, right);
    expect([comparison.identical, comparison.columnOrder]).toEqual([true, ["t"]]);
  });
});

describe("🔒 the squash's guard (AC5)", () => {
  const env = { DATABASE_URL: "postgresql://u@localhost:5435/quarkino_core" };

  it("refuses any database not named `_squash_a` or `_squash_b`, the development one first", () => {
    for (const name of [
      "quarkino_core",
      "quarkino_core_test",
      "quarkino_core_dbcheck",
      "x_squash_c",
      "x_squash_a_old",
    ]) {
      expect(() => assertSquashDatabase(`postgresql://u@localhost:5435/${name}`, env)).toThrow(
        /refusing/,
      );
    }
    expect(SQUASH_DATABASE.test("quarkino_core_squash_a")).toBe(true);
    expect(() =>
      assertSquashDatabase("postgresql://u@localhost:5435/quarkino_core_squash_b", env),
    ).not.toThrow();
  });

  it("refuses a squash-named database that is DATABASE_URL's", () => {
    const url = "postgresql://u@localhost:5435/quarkino_core_squash_a";
    expect(() => assertSquashDatabase(url, { DATABASE_URL: url })).toThrow(
      /DATABASE_URL's database/,
    );
  });

  it("derives the pair from the server's database, never from a squash name twice", () => {
    expect(squashUrls(env)).toEqual({
      a: "postgresql://u@localhost:5435/quarkino_core_squash_a",
      b: "postgresql://u@localhost:5435/quarkino_core_squash_b",
    });
    expect(
      squashUrls({
        ...env,
        SQUASH_DATABASE_URL: "postgresql://u@localhost:5435/w3_squash_a?schema=public",
      }),
    ).toEqual({
      a: "postgresql://u@localhost:5435/w3_squash_a",
      b: "postgresql://u@localhost:5435/w3_squash_b",
    });
  });
});
