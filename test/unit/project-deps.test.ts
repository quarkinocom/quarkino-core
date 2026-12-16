import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { licenceFindings, type Lockfile } from "../../scripts/licences/lib.js";
import { REVIEWED } from "../../scripts/licences/policy.js";
import { changeOffences, type DependencyCheck } from "../../scripts/project/core-untouched.js";
import {
  declarationProblems,
  packageProblems,
  type PackageJson,
} from "../../scripts/project/deps.js";

/**
 * A project's own npm dependency (M82 T82.5, D82.7): declared in
 * projects/project.json, written by `npm run project:deps`, and accepted by
 * `project:check` only as the base release's package.json plus exactly the
 * declared entries.
 *
 * The comparison is a pure function over two parsed files, tested here
 * exhaustively. The install itself needs the registry and is the proof's
 * (`scripts/project/prove-gate.ts`), with the rebase it is for.
 */

const ROOT = process.cwd();
const BASE: PackageJson = {
  name: "quarkino-core",
  version: "0.0.0-development",
  scripts: { build: "tsc" },
  dependencies: { fastify: "5.6.2", pino: "10.1.0" },
  devDependencies: { vitest: "4.0.0" },
  overrides: {},
};
const withDependencies = (dependencies: Record<string, string>, over: PackageJson = {}) => ({
  ...BASE,
  ...over,
  dependencies: { ...BASE.dependencies, ...dependencies },
});
const PHRASE = "an exact version, declared in projects/project.json";

describe("package.json against the release's and the declaration (AC1-AC3)", () => {
  it("accepts the release's file plus exactly the declared entry, whatever npm reordered", () => {
    // npm writes its own order; the comparison is by key.
    const head = { ...BASE, dependencies: { slugify: "1.6.6", pino: "10.1.0", fastify: "5.6.2" } };
    expect(packageProblems(BASE, head, { slugify: "1.6.6" })).toEqual([]);
    expect(packageProblems(BASE, BASE, {})).toEqual([]);
  });

  it("🔴 refuses the same entry made by hand with a caret, or not declared at all (AC2)", () => {
    const caret = packageProblems(BASE, withDependencies({ slugify: "^1.6.6" }), {
      slugify: "1.6.6",
    });
    expect(caret).toHaveLength(1);
    expect(caret[0]).toMatch(/^package.json dependency "slugify": \^1\.6\.6/);
    expect(caret[0]).toContain(PHRASE);

    const undeclared = packageProblems(BASE, withDependencies({ slugify: "1.6.6" }), {});
    expect(undeclared).toEqual([expect.stringContaining('"slugify": not declared')]);
    expect(undeclared[0]).toContain(PHRASE);
  });

  it.each([
    [
      "a core dependency's version changed",
      withDependencies({ fastify: "5.7.0" }),
      'package.json dependency "fastify": the core\'s, changed from 5.6.2 to 5.7.0.',
    ],
    [
      "a core dependency removed",
      { ...BASE, dependencies: { fastify: "5.6.2" } },
      'package.json dependency "pino": the core\'s, removed.',
    ],
    [
      "a new scripts entry",
      { ...BASE, scripts: { build: "tsc", mine: "node mine.js" } },
      'package.json "scripts": changed.',
    ],
    [
      "an overrides entry",
      { ...BASE, overrides: { pino: "9.0.0" } },
      'package.json "overrides": changed.',
    ],
    [
      "a dev dependency added",
      { ...BASE, devDependencies: { vitest: "4.0.0", mocha: "11.0.0" } },
      'package.json "devDependencies": changed.',
    ],
    ["a new top-level key", { ...BASE, workspaces: ["projects/*"] }, 'package.json "workspaces"'],
  ])("🔴 refuses %s, naming the key (AC3)", (_name, head, problem) => {
    const problems = packageProblems(BASE, head as PackageJson, {});
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(problem);
  });

  it("says a declared dependency missing from package.json is project:deps's to write", () => {
    expect(packageProblems(BASE, BASE, { slugify: "1.6.6" })).toEqual([
      expect.stringContaining(
        'projects/project.json declares "slugify", and package.json does not have it: run npm run project:deps.',
      ),
    ]);
  });

  it("🔴 refuses a declaration of a package the core already depends on: the core's version is the one", () => {
    expect(packageProblems(BASE, BASE, { pino: "10.1.0" })).toEqual([
      expect.stringContaining('declares "pino", which the core already depends on'),
    ]);
  });
});

describe("what project:deps refuses before installing anything (AC4)", () => {
  it("a package the core lists, in either section, and a version that is not exact", () => {
    expect(declarationProblems(BASE, { slugify: "1.6.6" })).toEqual([]);
    expect(declarationProblems(BASE, { fastify: "5.6.2" })).toEqual([
      expect.stringContaining('"fastify" is the core\'s dependency (5.6.2)'),
    ]);
    expect(declarationProblems(BASE, { vitest: "4.0.0" })).toEqual([
      expect.stringContaining('"vitest" is the core\'s dependency'),
    ]);
    expect(declarationProblems(BASE, { slugify: "^1.6.6" })).toEqual([
      '"slugify": ^1.6.6 is not an exact version.',
    ]);
  });
});

describe("project:check reads the two files by key", () => {
  const ok: DependencyCheck = {
    base: BASE,
    head: withDependencies({ slugify: "1.6.6" }),
    declared: { slugify: "1.6.6" },
  };

  it("accepts both files changed for a declared dependency (AC1)", () => {
    const changes = [
      { status: "M", path: "package.json" },
      { status: "M", path: "package-lock.json" },
      { status: "A", path: "src/projects/trial/lookups/module.ts" },
    ];
    expect(changeOffences(changes, () => ok)).toEqual([]);
  });

  it("🔴 refuses a lockfile changed alone, and either file removed", () => {
    expect(changeOffences([{ status: "M", path: "package-lock.json" }], () => ok)).toEqual([
      expect.stringContaining("package-lock.json: changed, and package.json is not"),
    ]);
    expect(changeOffences([{ status: "D", path: "package.json" }], () => ok)).toEqual([
      expect.stringContaining("package.json: removed"),
    ]);
  });

  it("reads the two commits only when package.json changed, and keeps refusing core files", () => {
    const read = vi.fn(() => ok);
    expect(changeOffences([{ status: "M", path: "src/app.ts" }], read)).toEqual([
      expect.stringContaining("src/app.ts: a core file"),
    ]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("a declared copyleft dependency is refused by licences:check (AC6)", () => {
  it("names it, with the chain from the root that ships it", () => {
    const lock: Lockfile = {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { slugify: "1.6.6", "some-copyleft": "1.0.0" } } as never,
        "node_modules/slugify": { version: "1.6.6", license: "MIT" } as never,
        "node_modules/some-copyleft": { version: "1.0.0", license: "GPL-3.0-only" } as never,
      },
    };
    const { findings, checked } = licenceFindings(lock, REVIEWED, () => null);
    expect(checked).toBe(2);
    // The policy's own reviews of packages this small lockfile lacks are
    // findings too; what matters is the declared package, named, and the
    // permissive one not.
    const messages = findings.map((finding) => finding.message);
    expect(messages.filter((message) => message.includes("some-copyleft"))).toHaveLength(1);
    expect(messages.some((message) => message.includes("slugify"))).toBe(false);
  });
});

describe("project:deps, run (AC4)", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "project-deps-"));
    git("init", "--quiet");
    writeFileSync(join(repo, "package.json"), readFileSync(join(ROOT, "package.json"), "utf8"));
    git("add", "package.json");
    git("commit", "--quiet", "-m", "the core's release");
    git("tag", "v2.0.0");
    mkdirSync(join(repo, "projects"));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("🔴 refuses a declared package the core lists, before it installs anything", () => {
    writeFileSync(
      join(repo, "projects/project.json"),
      JSON.stringify({ name: "trial", core: "v2.0.0", dependencies: { fastify: "5.0.0" } }),
    );
    const before = readFileSync(join(repo, "package.json"), "utf8");
    const ran = spawnSync(
      join(ROOT, "node_modules/.bin/tsx"),
      [join(ROOT, "scripts/project/deps.ts")],
      {
        cwd: repo,
        encoding: "utf8",
      },
    );
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('"fastify" is the core\'s dependency');
    expect(readFileSync(join(repo, "package.json"), "utf8")).toBe(before);
  });
}, 30_000);
