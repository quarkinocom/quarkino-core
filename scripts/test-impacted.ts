#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * Run only the tests a diff can affect (#22, IDEA-30.2).
 *
 * ## What this is for, and what it is NOT for
 *
 * The local loop. Every local run today is the whole suite, and the whole suite
 * is minutes — so a change to one service is verified by running six thousand
 * tests that cannot see it.
 *
 * **CI keeps running everything, and that is a hard boundary rather than a
 * phase-two decision (AC6).** The merge queue (`.github/workflows/ci.yml`)
 * runs the whole suite. A test a merge request never runs is worse than a slow one: the
 * slow one costs minutes, the skipped one costs a defect that reaches `main`
 * with a green pipeline attached to it.
 *
 * ## The rule it follows
 *
 * **Over-selecting is free; under-selecting is a false green.** Every judgement
 * call here resolves toward running MORE. When the tool cannot answer
 * confidently it runs everything and says which file made it give up — a
 * selection tool that is silent about its own scope is exactly how a false green
 * becomes trusted (AC4).
 *
 * ## What it is honestly worth here, measured
 *
 * Less than it looks, and the reason is worth knowing before you reach for it.
 *
 * The obvious way to make this tool narrow aggressively is to stop walking at
 * `src/app.ts`. It is the composition root — it registers every route — so
 * traversing it means "every endpoint test depends on every service", and the
 * selection collapses to almost the whole suite for any change under `src/`.
 *
 * **That cut was written, measured, and removed, because it is a false green in
 * this repository.** 106 test files reach `src/` through `app.ts` and through
 * NOTHING else: an endpoint test's only line into the source tree is
 * `await import("../../../src/app.js")`, and it never names the service it
 * exercises. `test/endpoint/order/claim-locale.test.ts` is the clean example —
 * it exists to catch a specific defect in `claim.service.ts`, and under the cut
 * a change to that service would not have selected it. The endpoint tier is
 * precisely where a service change most needs checking, so the one tier the cut
 * removed was the one that mattered.
 *
 * So the walk traverses everything, and the consequence is stated rather than
 * hidden: **for a change under `src/`, this tool will usually select most of the
 * suite.** Where it genuinely saves time is a diff that touches only tests,
 * scripts, documentation or fixtures — which, in a repository where most commits
 * are exactly that, is not nothing. Where it does not, it says so and runs
 * everything.
 *
 * A tool that admits it cannot beat the full suite for a given diff is worth
 * more than one that looks principled and quietly skips 106 files.
 */

export interface Selection {
  mode: "full" | "impacted";
  /** Test files to run. Empty in `full` mode — vitest is invoked with no filter. */
  files: string[];
  /** Why the mode is what it is, and what was left out. Printed, always. */
  reasons: string[];
}

/**
 * A changed file matching any of these means the full suite runs.
 *
 * Each entry is a claim that the file's blast radius cannot be computed from
 * imports — either because it is shared by everything (a utility, the error
 * shape, the message catalogue), because it changes the DATABASE rather than the
 * code (schema, migrations), or because it changes the harness the tests run
 * inside, which no import edge records.
 */
export const ALWAYS_FULL: { match: RegExp; why: string }[] = [
  // A folder since M73 T73.2: matching the old file's name would let a schema
  // edit select only its importers, and none import a .prisma file.
  { match: /^prisma\/schema\//, why: "the schema — every model in the suite reads it" },
  { match: /^prisma\.config\.ts$/, why: "which schema and migrations Prisma reads" },
  { match: /^prisma\/migrations\//, why: "a migration changes the database, not the code (AC5)" },
  { match: /^test\/helpers\//, why: "a test helper is imported by hundreds of files (AC3)" },
  { match: /^test\/setup\//, why: "the harness the whole suite runs inside" },
  { match: /^vitest\.config\.ts$/, why: "the runner's own configuration" },
  { match: /^(package\.json|package-lock\.json|tsconfig.*\.json)$/, why: "the build itself" },
  { match: /^src\/app\.ts$/, why: "the composition root — every route is registered here" },
  { match: /^src\/plugins\//, why: "a plugin runs on every request" },
  { match: /^src\/utils\//, why: "a shared utility, e.g. list-query or the error types (AC2)" },
  { match: /^src\/config\//, why: "the environment schema and the constants" },
  { match: /^src\/lib\//, why: "the facades over email, queues, cache and storage" },
  { match: /^src\/i18n\//, why: "the message catalogue and the error-code registry" },
  { match: /^src\/database\//, why: "the Prisma client singleton" },
  { match: /^src\/models\//, why: "the schemas every route validates against" },
  { match: /^src\/services\/authz\//, why: "authorisation is enforced on every guarded route" },
];

/** Which changed files, if any, force the full suite — with the reason each one gives. */
export function fullSuiteReasons(changed: string[]): string[] {
  const reasons: string[] = [];
  for (const file of changed) {
    const rule = ALWAYS_FULL.find((r) => r.match.test(file));
    if (rule) reasons.push(`${file} — ${rule.why}`);
  }
  return reasons;
}

/**
 * The selection itself, kept pure so it can be tested like any other code.
 *
 * `imports` is file → the repo-relative files it imports directly. The walk is
 * from each test file outward, so a test is selected when it can REACH a changed
 * file, which is the direction that matters: "what could this diff break?"
 */
export function selectImpacted(input: {
  changed: string[];
  imports: Map<string, string[]>;
  testFiles: string[];
  graphStale: boolean;
}): Selection {
  const { changed, imports, testFiles, graphStale } = input;

  if (changed.length === 0) {
    return { mode: "full", files: [], reasons: ["nothing has changed — nothing to narrow to"] };
  }

  const forced = fullSuiteReasons(changed);
  if (forced.length > 0) {
    return {
      mode: "full",
      files: [],
      reasons: ["the full suite runs because these changes reach everything:", ...forced],
    };
  }

  // A stale graph is stale DATA, and selecting from it would be selecting from
  // a description of routes that no longer exist (AC7).
  if (graphStale) {
    return {
      mode: "full",
      files: [],
      reasons: [
        "the endpoint graph is stale relative to the routes — run `npm run gen:inventory`.",
        "Selecting from it would be selecting from a description of the code that is out of date.",
      ],
    };
  }

  const changedSet = new Set(changed);
  const selected = new Set<string>(changed.filter((f) => testFiles.includes(f)));

  for (const test of testFiles) {
    if (selected.has(test)) continue;
    const seen = new Set<string>([test]);
    const stack = [test];
    while (stack.length > 0) {
      const file = stack.pop()!;
      if (changedSet.has(file)) {
        selected.add(test);
        break;
      }
      for (const next of imports.get(file) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
  }

  const skipped = testFiles.length - selected.size;
  return {
    mode: "impacted",
    files: [...selected].sort(),
    reasons: [
      `${selected.size} of ${testFiles.length} test files reach one of the ${changed.length} changed files.`,
      `${skipped} files are NOT being run. This is a local convenience and not a verification:`,
      "CI runs the whole suite, and so should you before you push.",
    ],
  };
}

// ---------------------------------------------------------------------------
// The impure half: reading the repository.
// ---------------------------------------------------------------------------

const REPO = resolve(import.meta.dirname, "..");

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: REPO, encoding: "utf8" });
}

/** Changed relative to `base` if given, otherwise the working tree against HEAD. */
export function changedFiles(base?: string): string[] {
  const tracked = base
    ? git("diff", "--name-only", `${base}...HEAD`)
    : git("diff", "--name-only", "HEAD");
  const untracked = base ? "" : git("ls-files", "--others", "--exclude-standard");
  return [
    ...new Set(
      `${tracked}\n${untracked}`
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  ];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated" && entry.name !== "node_modules") walk(full, out);
    } else if (entry.name.endsWith(".ts")) {
      out.push(relative(REPO, full));
    }
  }
  return out;
}

/**
 * Direct import edges, read statically.
 *
 * Only relative specifiers are followed — a package import cannot lead back to a
 * file in this repository. `.js` specifiers are rewritten to `.ts`, which is how
 * this codebase writes every internal import.
 */
export function buildImportGraph(files: string[]): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const source = readFileSync(join(REPO, file), "utf8");
    const targets: string[] = [];
    for (const m of source.matchAll(/from\s+"(\.[^"]+)"|import\s*\(\s*"(\.[^"]+)"/g)) {
      const specifier = m[1] ?? m[2]!;
      const guess = relative(REPO, resolve(REPO, dirname(file), specifier)).replace(/\.js$/, ".ts");
      const candidates = [guess, guess.replace(/\.ts$/, "/index.ts"), `${guess}.ts`];
      const hit = candidates.find((c) => existsSync(join(REPO, c)));
      if (hit) targets.push(hit);
    }
    graph.set(file, targets);
  }
  return graph;
}

/** Whether the generated endpoint graph still matches the routes (AC7). */
export function graphIsStale(): boolean {
  try {
    execFileSync("npm", ["run", "--silent", "gen:inventory:check"], { cwd: REPO, stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
}

function main(): void {
  const baseFlag = process.argv.indexOf("--base");
  const base = baseFlag === -1 ? undefined : process.argv[baseFlag + 1];

  const sources = [...walk(join(REPO, "src")), ...walk(join(REPO, "test"))];
  const testFiles = sources.filter((f) => f.endsWith(".test.ts"));
  const selection = selectImpacted({
    changed: changedFiles(base),
    imports: buildImportGraph(sources),
    testFiles,
    graphStale: graphIsStale(),
  });

  for (const line of selection.reasons) console.error(line);
  console.error("");

  if (selection.mode === "impacted" && selection.files.length === 0) {
    console.error("Nothing to run: no test file reaches the changed files.");
    console.error("That is a claim about the diff, not a pass. Run `npm test` before you push.");
    return;
  }

  // Everything after `--` goes to vitest as it is: CI passes `--shard=i/n`.
  const passThrough = process.argv.indexOf("--");
  let extra = passThrough === -1 ? [] : process.argv.slice(passThrough + 1);
  // Vitest refuses a shard count larger than the number of files. With fewer
  // files than shards, the first shard runs them all and the others have none.
  const shardArg = extra.find((a) => a.startsWith("--shard="));
  const shard = shardArg?.match(/^--shard=(\d+)\/(\d+)$/);
  if (shard && selection.files.length > 0 && selection.files.length < Number(shard[2])) {
    if (shard[1] !== "1") {
      console.error(
        `Shard ${shard[1]}/${shard[2]}: ${selection.files.length} files, all run by shard 1.`,
      );
      return;
    }
    extra = extra.filter((a) => a !== shardArg);
  }
  const args = ["vitest", "run", ...selection.files, ...extra];
  execFileSync("npx", args, { cwd: REPO, stdio: "inherit" });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
