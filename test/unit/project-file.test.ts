import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GATE } from "../../scripts/gate/definition.js";
import { PROJECT_MODULES } from "../../src/projects/index.js";
import {
  assertCoreInHistory,
  modulesProblem,
  parseProjectFile,
  PROJECT_FILE,
  ProjectFileError,
  projectFileProblems,
  resolveBase,
} from "../../scripts/project/project-file.js";

/**
 * `projects/project.json` (M82 T82.2, D82.2): one versioned answer to "which
 * core is this built on, and what does its instance run", read by every
 * project command instead of a tag typed on each.
 *
 * The history checks run a real `git` in a temporary repository, two commits
 * and a tag, not a mocked one: "is an ancestor" and "this clone does not have
 * it" are git's answers, and a mock would answer whatever the test expected.
 */

const ROOT = process.cwd();
const VALID = {
  name: "trial",
  core: "v2.0.0",
  modules: ["wallet"],
  dependencies: {},
  foreignKeys: [],
};
const KEY = { from: "trial_notes.user_id", to: "users.id", onDelete: "CASCADE" } as const;

describe("the file's shape", () => {
  it("reads a whole file, and one with only a name and a core", () => {
    expect(parseProjectFile(JSON.stringify(VALID))).toEqual(VALID);
    expect(parseProjectFile('{"name": "trial", "core": "v2.0.0-rc.1"}')).toEqual({
      name: "trial",
      core: "v2.0.0-rc.1",
      dependencies: {},
      foreignKeys: [],
    });
    // A fork cut from a commit, before the release it waits for is tagged (D82.9).
    const commit = "b104cc7620a827d10588e036638a8347818a3af9";
    expect(parseProjectFile(JSON.stringify({ name: "trial", core: commit })).core).toBe(commit);
  });

  it.each([
    ["an unknown key", { ...VALID, base: "v1" }, "/base: not a field of projects/project.json"],
    ["an upper-case letter in the name", { ...VALID, name: "Trial" }, "/name: must match"],
    ["a name of 21 characters", { ...VALID, name: "a".repeat(21) }, "/name: must match"],
    ["a name ending in a hyphen", { ...VALID, name: "trial-" }, "/name: must match"],
    ["a core that is a branch", { ...VALID, core: "main" }, "/core: must match"],
    ["a core without its v", { ...VALID, core: "2.0.0" }, "/core: must match"],
    ["a core with a range", { ...VALID, core: "v2.0.x" }, "/core: must match"],
    ["no core", { name: "trial" }, "/core: required"],
    ["a module named twice", { ...VALID, modules: ["wallet", "wallet"] }, "/modules: must NOT"],
    ["an empty module list", { ...VALID, modules: [] }, "/modules: must NOT have fewer"],
    ["a module id with a capital", { ...VALID, modules: ["Wallet"] }, "/modules/0: must match"],
    [
      "a dependency at a range",
      { ...VALID, dependencies: { "left-pad": "^1.3.0" } },
      "/dependencies/left-pad: must match",
    ],
    [
      "a dependency that is no package name",
      { ...VALID, dependencies: { "Left Pad": "1.3.0" } },
      "/dependencies/Left Pad: not a package name",
    ],
  ])("refuses %s, at the field's path (AC4)", (_name, value, problem) => {
    expect(projectFileProblems(value).join("\n")).toContain(problem);
    expect(() => parseProjectFile(JSON.stringify(value))).toThrow(ProjectFileError);
    expect(() => parseProjectFile(JSON.stringify(value))).toThrow(PROJECT_FILE);
  });

  it("reads a declared foreign key, each action, and a column with one key at most (#1455)", () => {
    expect(parseProjectFile(JSON.stringify({ ...VALID, foreignKeys: [KEY] })).foreignKeys).toEqual([
      KEY,
    ]);
    for (const onDelete of ["CASCADE", "SET NULL", "RESTRICT", "NO ACTION"]) {
      expect(projectFileProblems({ ...VALID, foreignKeys: [{ ...KEY, onDelete }] })).toEqual([]);
    }
  });

  it.each([
    [
      "a key without its action",
      { from: KEY.from, to: KEY.to },
      "/foreignKeys/0/onDelete: required",
    ],
    [
      "an action that is not one",
      { ...KEY, onDelete: "SET DEFAULT" },
      "/foreignKeys/0/onDelete: must be one of CASCADE, SET NULL, RESTRICT, NO ACTION",
    ],
    [
      "a lower-case action",
      { ...KEY, onDelete: "cascade" },
      "/foreignKeys/0/onDelete: must be one of",
    ],
    [
      "a from without a column",
      { ...KEY, from: "trial_notes" },
      "/foreignKeys/0/from: must be <table>.<column>",
    ],
    [
      "a to with a schema",
      { ...KEY, to: "public.users.id" },
      "/foreignKeys/0/to: must be <table>.<column>",
    ],
    [
      "a model name for a table",
      { ...KEY, from: "TrialNote.userId" },
      "/foreignKeys/0/from: must be <table>.<column>",
    ],
    ["an unknown field", { ...KEY, name: "x" }, "/foreignKeys/0/name: not a field"],
  ])("refuses a foreign key with %s, at its path (#1455)", (_name, key, problem) => {
    expect(projectFileProblems({ ...VALID, foreignKeys: [key] }).join("\n")).toContain(problem);
  });

  it("refuses two keys on one column, and a foreignKeys that is no list (#1455)", () => {
    const twice = projectFileProblems({
      ...VALID,
      foreignKeys: [KEY, { ...KEY, to: "users.email", onDelete: "RESTRICT" }],
    });
    expect(twice).toEqual([
      "/foreignKeys/1/from: trial_notes.user_id already has a key, at /foreignKeys/0",
    ]);
    expect(projectFileProblems({ ...VALID, foreignKeys: KEY }).join("\n")).toContain(
      "/foreignKeys: must be array",
    );
  });

  it("refuses a file that is not JSON, naming the file", () => {
    expect(() => parseProjectFile("{ name: trial }")).toThrow(
      /^projects\/project.json is not JSON/,
    );
  });

  it("is shaped by the schema beside the reader, which an editor can be pointed at", () => {
    const schema = JSON.parse(
      readFileSync(join(ROOT, "scripts/project/project-file.schema.json"), "utf8"),
    ) as { additionalProperties: boolean; required: string[]; properties: object };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["name", "core"]);
    expect(Object.keys(schema.properties).sort()).toEqual(
      ["$schema", "core", "dependencies", "foreignKeys", "modules", "name"].sort(),
    );
    expect(projectFileProblems({ ...VALID, $schema: "../scripts/project/x.json" })).toEqual([]);
  });
});

describe("the modules it names, in the boot's words (AC4)", () => {
  // The resolver loads every module definition, which is most of the
  // application's tree: seconds the first time, so in a hook, under the hook's
  // limit, and not in the first case's.
  beforeAll(async () => {
    await import("../../src/modules/selection.js");
  });

  it("accepts modules the core has, with what they depend on", async () => {
    expect(await modulesProblem(["content", "wallet", "commerce", "payments"])).toBeNull();
  });

  it("refuses a module that is not registered, and one whose dependency is left out", async () => {
    const unknown = await modulesProblem(["wallet", "lookups"]);
    expect(unknown).toMatch(/^projects\/project.json \/modules: .*an unknown module: lookups/);
    // The message is the resolver's: the same an operator reads at boot.
    expect(await modulesProblem(["commerce"])).toMatch(/commerce requires .*content/);
  });
});

describe("the base, from the flag or the file, against a real history", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const writeProject = (value: object) => {
    mkdirSync(join(repo, "projects"), { recursive: true });
    writeFileSync(join(repo, PROJECT_FILE), JSON.stringify(value));
  };

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "project-file-"));
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(repo, "core.txt"), "the core\n");
    // The gate's runner reads the Node version the core asks for from these.
    for (const file of [".nvmrc", "package.json"]) {
      writeFileSync(join(repo, file), readFileSync(join(ROOT, file), "utf8"));
    }
    git("add", "core.txt", ".nvmrc", "package.json");
    git("commit", "--quiet", "-m", "the core's release");
    git("tag", "v2.0.0");
    // A release the fork is NOT built on: on a branch of its own.
    git("checkout", "--quiet", "-b", "next");
    writeFileSync(join(repo, "core.txt"), "the core, later\n");
    git("commit", "--quiet", "-am", "a later core release");
    git("tag", "v2.1.0");
    git("checkout", "--quiet", "main");
    writeProject({ name: "trial", core: "v2.0.0" });
    git("add", PROJECT_FILE);
    git("commit", "--quiet", "-m", "the project");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("takes core from the file when no flag is given (AC1)", () => {
    expect(resolveBase(undefined, "project:check", repo)).toMatchObject({
      base: "v2.0.0",
      from: "file",
      note: "Base v2.0.0, from projects/project.json.",
    });
  });

  it("lets the flag win, and says so (AC2)", () => {
    const resolved = resolveBase("v1.0.1", "project:check", repo);
    expect(resolved).toMatchObject({ base: "v1.0.1", from: "flag" });
    expect(resolved.note).toBe(
      "--base v1.0.1 given: it wins over projects/project.json, which names v2.0.0.",
    );
    expect(resolveBase("v2.0.0", "project:check", repo).note).toBeUndefined();
  });

  it("🔴 refuses a core that is not an ancestor of HEAD, naming the file, the tag and the fix (AC3)", () => {
    expect(() => assertCoreInHistory("v2.1.0", repo)).toThrow(
      "projects/project.json names core v2.1.0, which is not an ancestor of HEAD. If you rebased " +
        "onto another core release, move `core` to the release you rebased onto",
    );
    expect(() => assertCoreInHistory("v2.0.0", repo)).not.toThrow();
  });

  it("🔴 tells a tag this clone does not have from one that is not an ancestor", () => {
    // A shallow CI clone has no tags: "not an ancestor" would send its reader
    // looking for a rebase that did not happen.
    expect(() => assertCoreInHistory("v9.9.9", repo)).toThrow(
      /names core v9\.9\.9, which this clone does not have\. Fetch it \(git fetch core tag v9\.9\.9/,
    );
  });

  it("names the pipeline's fix for a tag the clone does not have: push it to the project", () => {
    // The fork trial's pipeline on its first core update: the template fetches
    // the tag from the project's own repository, where nobody had pushed it.
    expect(() => assertCoreInHistory("v9.9.9", repo)).toThrow(
      "push it there once (git push -o ci.skip origin v9.9.9).",
    );
  });

  it("with neither, keeps the command's message and adds one line naming the file (AC5)", () => {
    const bare = mkdtempSync(join(tmpdir(), "project-file-none-"));
    try {
      expect(() => resolveBase(undefined, "project:gate", bare)).toThrow(
        "project:gate needs the core release the project is built on: --base <tag>\n" +
          '  Or write it once, as "core", in projects/project.json.',
      );
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  describe("both commands, run", () => {
    const run = (script: string, ...args: string[]) =>
      // tsx from this checkout: the scratch repository has no node_modules.
      spawnSync(
        join(ROOT, "node_modules/.bin/tsx"),
        [join(ROOT, "scripts/project", script), ...args],
        {
          cwd: repo,
          encoding: "utf8",
        },
      );

    it("project:check compares with the file's core, with no flag (AC1)", () => {
      const ran = run("core-untouched.ts");
      expect(ran.stdout).toContain("Base v2.0.0, from projects/project.json.");
      expect(ran.stdout).toContain("project:check passed: 1 changed file(s)");
      expect(ran.status).toBe(0);
    });

    it("🔴 both exit non-zero on a core that is not an ancestor (AC3)", () => {
      writeProject({ name: "trial", core: "v2.1.0" });
      try {
        for (const script of ["core-untouched.ts", "run-gate.ts"]) {
          const ran = run(script);
          expect(ran.status, script).toBe(2);
          expect(ran.stderr, script).toContain(
            "projects/project.json names core v2.1.0, which is not an ancestor of HEAD",
          );
          expect(ran.stderr, script).toContain("move `core` to the release you rebased onto");
        }
      } finally {
        git("checkout", "--quiet", "--", PROJECT_FILE);
      }
    });

    /**
     * On a branch of its own: a project file naming a module nobody registered,
     * committed. Only the refusal that comes BEFORE the modules load is run
     * here: a child process that loads every module took 29 s of a 30 s budget
     * on the CI runner (pipeline 8765), against 1.7 s on a laptop. The module
     * refusal itself is the reader's, tested in-process above, and which runner
     * checks it is `gateChecksModules`'s, tested in project-gate.test.ts.
     */
    const withUnknownModule = (body: () => void) => {
      git("checkout", "--quiet", "-b", "offending");
      try {
        writeProject({ name: "trial", core: "v2.0.0", modules: ["no_such_module"] });
        git("commit", "--quiet", "-am", "a module nobody registered");
        body();
      } finally {
        git("checkout", "--quiet", "main");
        git("branch", "--quiet", "-D", "offending");
      }
    };

    it("🔴 project:check answers a core file's change before it loads a module (T82.7 AC4)", () => {
      // Loading every module took 25 s of a fork's 160 s check job; a change
      // to a core file is the one rule, and is answered without them.
      withUnknownModule(() => {
        writeFileSync(join(repo, "core.txt"), "the core, edited by a project\n");
        git("commit", "--quiet", "-am", "a project edits the core");
        const offending = run("core-untouched.ts");
        expect(offending.status).toBe(1);
        expect(offending.stderr).toContain("core.txt: a core file");
        expect(offending.stderr).not.toContain("/modules");
      });
    });
  }, 30_000);
});

describe("the core's own checkout (AC6)", () => {
  it("has no project file, and its gate reads none", () => {
    // The core ships no project and no project file, together. A fork has
    // both, and runs this file in its gate: there only the second half holds.
    if (PROJECT_MODULES.length === 0) expect(existsSync(join(ROOT, PROJECT_FILE))).toBe(false);
    const definition = readFileSync(join(ROOT, "scripts/gate/definition.ts"), "utf8");
    expect(definition).not.toMatch(/project-file|project\.json/);
    expect(GATE.some((step) => /project:/.test(`${step.local} ${step.ci}`))).toBe(false);
  });
});
