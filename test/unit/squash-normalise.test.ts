import { describe, expect, it } from "vitest";
import {
  compareDumps,
  normaliseDump,
  renderDump,
  splitStatements,
  statementCount,
} from "../../scripts/db/squash/normalise.js";

/**
 * The `pg_dump` normaliser (M73 T73.5 ST1): what it may set aside, and what it
 * must keep, so the dump comparison says "identical" only when it is.
 */

const same = (a: string, b: string) => compareDumps(normaliseDump(a), normaliseDump(b));

const TABLE = `CREATE TABLE public.probes (
    id text NOT NULL,
    kind text NOT NULL,
    rank integer DEFAULT 0 NOT NULL,
    CONSTRAINT probes_rank_check CHECK ((rank >= 0)),
    CONSTRAINT probes_kind_check CHECK ((kind <> ''::text))
);`;

describe("splitting statements", () => {
  it("does not split inside a dollar-quoted body, a string or an identifier", () => {
    const sql = [
      "CREATE FUNCTION public.f() RETURNS trigger LANGUAGE plpgsql AS $_$",
      "BEGIN NEW.a := 'x;y'; RETURN NEW; END",
      "$_$;",
      "INSERT INTO t VALUES ('a;b');",
      'CREATE TABLE "odd;name" (id int);',
      "-- a comment; with a semicolon",
      "SELECT 1;",
    ].join("\n");
    expect(splitStatements(sql)).toHaveLength(4);
  });
});

describe("normalising a dump", () => {
  it("sets aside comments, SETs, \\restrict lines and the migrations ledger", () => {
    const dump = [
      "\\restrict AbC123randomKey",
      "--",
      "-- PostgreSQL database dump",
      "SET statement_timeout = 0;",
      "SELECT pg_catalog.set_config('search_path', '', false);",
      "CREATE TABLE public._prisma_migrations (id character varying(36) NOT NULL);",
      "CREATE INDEX probes_kind_idx ON public.probes USING btree (kind);",
      "\\unrestrict AbC123randomKey",
    ].join("\n");
    expect(renderDump(normaliseDump(dump))).toBe(
      "-- indexes\nCREATE INDEX probes_kind_idx ON public.probes USING btree (kind);",
    );
  });

  it("does not care about the order of CHECKs, or of statements within a class", () => {
    const reordered = `CREATE TABLE public.probes (
    rank integer DEFAULT 0 NOT NULL,
    CONSTRAINT probes_kind_check CHECK ((kind <> ''::text)),
    id text NOT NULL,
    CONSTRAINT probes_rank_check CHECK ((rank >= 0)),
    kind text NOT NULL
);`;
    const checks = (first: string, second: string) =>
      [
        `ALTER TABLE ONLY public.probes ADD CONSTRAINT ${first} CHECK ((rank < 10));`,
        `ALTER TABLE ONLY public.probes ADD CONSTRAINT ${second} CHECK ((rank > -1));`,
      ].join("\n");
    expect(same(`${TABLE}\n${checks("a", "b")}`, `${checks("a", "b")}\n${reordered}`)).toEqual([]);
  });

  it("does not care about column order: the catalogue comparison reports it (AC10)", () => {
    const moved = TABLE.replace(
      "    id text NOT NULL,\n    kind text NOT NULL,",
      "    kind text NOT NULL,\n    id text NOT NULL,",
    );
    expect(moved).not.toBe(TABLE);
    expect(same(TABLE, moved)).toEqual([]);
  });

  it("compares a function body token by token, whatever its whitespace", () => {
    const body = (text: string) =>
      `CREATE FUNCTION public.touch() RETURNS trigger\n    LANGUAGE plpgsql\n    AS $$\n${text}\n$$;`;
    expect(
      same(
        body("BEGIN\n  NEW.rank := NEW.rank + 1;\n  RETURN NEW;\nEND"),
        body("BEGIN\nNEW.rank  :=  NEW.rank + 1;   \n\n    RETURN NEW;\nEND"),
      ),
    ).toEqual([]);
    expect(
      same(
        body("BEGIN NEW.rank := NEW.rank + 1; RETURN NEW; END"),
        body("BEGIN NEW.rank := NEW.rank + 2; RETURN NEW; END"),
      ),
    ).toEqual([
      "functions: only in A: CREATE FUNCTION public.touch() RETURNS trigger",
      "functions: only in B: CREATE FUNCTION public.touch() RETURNS trigger",
    ]);
  });

  it("keeps an enum's label order: ORDER BY follows it", () => {
    const enumOf = (labels: string[]) =>
      `CREATE TYPE public.state AS ENUM (\n${labels.map((l) => `    '${l}'`).join(",\n")}\n);`;
    expect(
      same(enumOf(["OPEN", "ARCHIVED", "CLOSED"]), enumOf(["OPEN", "CLOSED", "ARCHIVED"])),
    ).toEqual([
      "types: only in A: CREATE TYPE public.state AS ENUM (",
      "types: only in B: CREATE TYPE public.state AS ENUM (",
    ]);
  });

  it("keeps an index's whole definition: NULLS NOT DISTINCT under an unchanged name differs (AC9)", () => {
    const index =
      "CREATE UNIQUE INDEX probes_kind_group_key ON public.probes USING btree (kind, group_id)";
    expect(same(`${index} NULLS NOT DISTINCT;`, `${index};`)).toEqual([
      `indexes: only in A: ${index} NULLS NOT DISTINCT`,
      `indexes: only in B: ${index}`,
    ]);
  });

  it("counts the statements it compared, and a duplicate is a difference", () => {
    const index = "CREATE INDEX probes_kind_idx ON public.probes USING btree (kind);";
    expect(statementCount(normaliseDump(`${TABLE}\n${index}`))).toBe(2);
    expect(same(`${index}\n${index}`, index)).toEqual([
      "indexes: only in A: CREATE INDEX probes_kind_idx ON public.probes USING btree (kind)",
    ]);
  });
});
