import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutComments } from "../endpoint/_meta/org-scope-predicates.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * `Province` stays retired (M54 T54.8 AC 4).
 *
 * A grep somebody ran once is a fact about an afternoon. This is the rule: the
 * flat table was a SECOND place that knows what a place is, and the whole value
 * of retiring it is lost the moment something reintroduces it — which is what
 * happens when a later reader finds `prisma.province` in an old branch, a doc,
 * or their own memory, and puts it back because "it used to work".
 *
 * The exclusion is named rather than pattern-swept: the generated Prisma
 * client. The migration that performed the retirement, which necessarily
 * mentioned the table it dropped, went at the squash (M73 T73.6), with the
 * `down.sql` beside it and the test that ran both.
 */

const ROOT = process.cwd();
const SEARCHED = ["src", "prisma", "scripts", "test"];

/** The generated client is not source. */
const ALLOWED = [
  "src/generated/",
  // This file, which has to name what it forbids.
  "test/unit/province-retired.test.ts",
];

/**
 * The scaffold tests' scratch output (`make-definition.test.ts`, gitignored),
 * which that test writes and deletes while this one runs. Walking it is a race:
 * a file listed and then removed before it is read fails this test with ENOENT,
 * which it did once in a full `_meta` run. It is not source, so it is not
 * searched — skipped by path, before anything under it is listed.
 */
const SCRATCH = join(ROOT, "test/tmp");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (entry === "node_modules" || p === SCRATCH) continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/**
 * Comments out, before anything is scanned.
 *
 * The reader that replaced this table has a doc comment saying what it replaced
 * — `prisma.province.findMany` — and a scan over raw text flags it. That is the
 * same false positive T54.3's structural test hit: a rule that punishes a file
 * for EXPLAINING the rule teaches people to stop explaining.
 */
function stripComments(text: string): string {
  // The SQL half: `--` to end of line is a comment in a migration, and the
  // shared scanner only knows the JavaScript spellings.
  return withoutComments(text).replace(/^\s*--.*$/gm, "");
}

function sources(): { path: string; text: string }[] {
  const files: { path: string; text: string }[] = [];
  for (const dir of SEARCHED) {
    for (const file of walk(join(ROOT, dir))) {
      const rel = relative(ROOT, file).replaceAll("\\", "/");
      if (ALLOWED.some((prefix) => rel.startsWith(prefix))) continue;
      if (!/\.(ts|sql|prisma)$/.test(rel)) continue;
      files.push({ path: rel, text: stripComments(readFileSync(file, "utf8")) });
    }
  }
  return files;
}

describe("the Province table stays retired (M54 T54.8 AC 4)", () => {
  it("nothing reads `prisma.province`", () => {
    const offenders = sources()
      .filter((f) => /\bprisma\s*\.\s*province\b/.test(f.text))
      .map((f) => f.path);
    expect(
      offenders,
      "The `provinces` table was retired into the division tree (M54 T54.8). Read " +
        "`listProvinces` in `reference.repository.ts`, which returns PROVINCE-level " +
        "divisions under the country:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
    // 9.1 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("the schema declares no `Province` model and `Country` has no relation to one", () => {
    const schema = readSchemaSources();
    expect(schema).not.toMatch(/^model Province\b/m);
    expect(schema).not.toMatch(/provinces\s+Province\[\]/);
  });

  it("`Country` keeps the customs attributes D54.2 deliberately left alone (AC 5)", () => {
    // The retirement must not have taken the model with it. `isEu` drives VAT
    // treatment and EU-free shipping, both binding client rules, and it is the
    // reason `Country` and the tree are not duplicates of each other.
    const schema = readSchemaSources();
    const model = schema.slice(schema.indexOf("model Country {"));
    const body = model.slice(0, model.indexOf("\n}"));
    for (const field of ["code", "name", "region", "isEu"]) {
      expect(body).toContain(field);
    }
  });
});
