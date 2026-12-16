import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Every TypeScript file in the repo is inside the typecheck gate — or is a
 * declared, explained exception.
 *
 * `npm run typecheck` used to run two configs, neither of which covered
 * `scripts/`. The consequence was not theoretical: a field named `handOff` was
 * added to an entry in `scripts/endpoint-inventory/bundle-map.ts` — an array
 * explicitly typed `BundleDef[]`, where the real field is `exclude` — and the
 * gate passed. TypeScript's excess-property check would have caught it in the
 * editor; the gate could not see the file at all. It surfaced later, at runtime,
 * as endpoints claimed by two bundles.
 *
 * That is the same shape as #528 (the seed's folder invisible to the gate), and a
 * bug that recurs is a bug whose fix was an instance rather than a rule. So this
 * asserts the RULE: adding a new top-level directory of TypeScript without
 * adding it to `typecheck` fails here, at the moment it is written.
 */

const REPO_ROOT = join(import.meta.dirname, "../..");

/**
 * Directories of TypeScript the gate deliberately does not cover, each with the
 * reason. Deliberately noisy to use: an entry here is a decision somebody wrote
 * down and a reviewer can see, which is the opposite of an omission.
 */
const UNCOVERED: Record<string, string> = {
  // Empty, and that is the point. `test/` lived here through #543 — 332 files
  // that vitest transpiles without checking, so nothing had ever compiled them.
  // It is in the gate now. An entry added back needs the reason written down.
};

/** The configs `npm run typecheck` actually runs, parsed out of the script. */
export function configsInTypecheck(script: string): string[] {
  return [...script.matchAll(/-p\s+(\S+\.json)/g)].map((m) => m[1]!);
}

/** A tsconfig's `include` globs, tolerating the comments tsconfig allows. */
function includesOf(configPath: string): string[] {
  const raw = readFileSync(join(REPO_ROOT, configPath), "utf8");
  const stripped = raw.replace(/^\s*\/\/.*$/gm, "");
  return (JSON.parse(stripped) as { include?: string[] }).include ?? [];
}

/** Top-level entries that contain TypeScript, whether a directory or a lone file. */
function typescriptRoots(): string[] {
  const skip = new Set(["node_modules", "dist", ".git", ".claude", "docs", "tools"]);
  const roots = new Set<string>();
  for (const entry of readdirSync(REPO_ROOT)) {
    if (skip.has(entry) || entry.startsWith(".")) continue;
    const full = join(REPO_ROOT, entry);
    if (statSync(full).isDirectory()) {
      if (containsTypeScript(full)) roots.add(entry);
    } else if (entry.endsWith(".ts")) {
      roots.add(entry);
    }
  }
  return [...roots].sort();
}

function containsTypeScript(dir: string): boolean {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "generated") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (containsTypeScript(full)) return true;
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      return true;
    }
  }
  return false;
}

/** Does any include glob reach into this root? */
export function coveredBy(root: string, includes: string[]): boolean {
  return includes.some((glob) => glob === root || glob.startsWith(`${root}/`));
}

/** Every `*.test.ts` under a root, as repo-relative paths. */
function collectTests(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "generated") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...collectTests(full));
    else if (entry.name.endsWith(".test.ts")) found.push(relative(REPO_ROOT, full));
  }
  return found;
}

/**
 * The files a tsconfig actually resolves — asked of TypeScript rather than
 * re-implemented, so `exclude`, `files` and glob semantics are the compiler's
 * own and cannot drift from what the gate really compiles.
 */
function filesResolvedBy(configPath: string): string[] {
  const full = join(REPO_ROOT, configPath);
  const read = ts.readConfigFile(full, ts.sys.readFile);
  expect(read.error, `could not read ${configPath}`).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, REPO_ROOT, undefined, full);
  return parsed.fileNames.map((f) => relative(REPO_ROOT, resolve(f)));
}

describe("the typecheck gate covers the repo (#528, and the scripts/ recurrence)", () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const configs = configsInTypecheck(pkg.scripts.typecheck!);
  const includes = configs.flatMap(includesOf);

  it("runs more than one config, so the parse below is not vacuous", () => {
    expect(configs.length).toBeGreaterThanOrEqual(2);
    expect(includes.length).toBeGreaterThan(0);
  });

  it("covers every top-level TypeScript root, or says why not", () => {
    const uncovered = typescriptRoots().filter(
      (root) => !coveredBy(root, includes) && !(root in UNCOVERED),
    );
    expect(
      uncovered,
      `these contain TypeScript that \`npm run typecheck\` never compiles. Add them ` +
        `to a config in the typecheck script, or add them to UNCOVERED in this file ` +
        `WITH the reason:\n  ${uncovered.join("\n  ")}`,
    ).toEqual([]);
  });

  it("covers scripts/ specifically — the recurrence this test exists for", () => {
    expect(coveredBy("scripts", includes)).toBe(true);
  });

  it("covers the root-level tooling configs, which belong to nobody's directory", () => {
    // `prisma.config.ts` and `vitest.config.ts` sit at the root and so fell
    // through every directory-shaped include. Both decide how the build and the
    // suite run, which makes a silent type error in them expensive.
    expect(coveredBy("prisma.config.ts", includes)).toBe(true);
    expect(coveredBy("vitest.config.ts", includes)).toBe(true);
  });

  /**
   * The directory checks above were not enough, and #549 is why.
   *
   * `src/` is covered, so every check above passed — while
   * `tsconfig.build.json` excluded every test file by name and
   * `tsconfig.test.json` included only `test/`, so the 52 files living beside the code under
   * `src/` were read by NO project. Vitest ran them; nothing compiled them.
   * Twenty-six real type errors were hiding there, one of them a `User` fixture
   * missing thirteen columns — four of them secrets the file exists to prove are
   * never leaked.
   *
   * The hole was granularity: coverage was asserted per DIRECTORY and lost per
   * FILE, because `exclude` was never read. So this asks TypeScript itself which
   * files each project resolves, and compares that against what vitest runs.
   */
  it("typechecks every file vitest runs — per FILE, not per directory (#549)", () => {
    const vitestConfig = readFileSync(join(REPO_ROOT, "vitest.config.ts"), "utf8");
    const includeGlobs = [...vitestConfig.matchAll(/"((?:src|test)\/\*\*\/\*\.test\.ts)"/g)].map(
      (m) => m[1]!,
    );
    expect(includeGlobs.length, "vitest's include globs could not be parsed").toBeGreaterThan(0);

    const suiteFiles = new Set(
      includeGlobs.flatMap((glob) => {
        const root = join(REPO_ROOT, glob.split("/")[0]!);
        return collectTests(root);
      }),
    );
    expect(
      suiteFiles.size,
      "no test files found — the comparison would be vacuous",
    ).toBeGreaterThan(100);

    const typechecked = new Set<string>();
    for (const config of configs) {
      for (const file of filesResolvedBy(config)) typechecked.add(file);
    }

    const unchecked = [...suiteFiles].filter((f) => !typechecked.has(f)).sort();
    expect(
      unchecked,
      `vitest runs these and \`npm run typecheck\` compiles none of them. A test ` +
        `nothing typechecks hides breaking changes until the suite runs, or forever ` +
        `if its fixture drifts. Add them to a config in the typecheck script:\n  ` +
        unchecked.join("\n  "),
    ).toEqual([]);
  });

  it("every declared exception is still real — a stale one is a hole in the rule", () => {
    const roots = new Set(typescriptRoots());
    const stale = Object.keys(UNCOVERED).filter(
      (root) => !roots.has(root) || coveredBy(root, includes),
    );
    expect(
      stale,
      `these are declared uncovered but are now covered (or gone). Remove them ` +
        `from UNCOVERED:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });
});
