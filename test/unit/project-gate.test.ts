import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectOffences } from "../../scripts/deps/check.js";
import { GATE } from "../../scripts/gate/definition.js";
import {
  CORE_STEPS,
  LEFT_OUT_TESTS,
  PROJECT_GATE,
  PROJECT_GROUPS,
  gateChecksModules,
  SUITE_FOLDERS,
  suiteCommand,
  TEAM_PATHS,
  withArguments,
} from "../../scripts/project/gate.js";
import { PROJECT_MODULES } from "../../src/projects/index.js";
import {
  collisionAnswersOutsideTheProject,
  outsideTheProject,
  PROJECT_ENTRIES_FILE,
  projectGuardEntries,
} from "../helpers/project-entries.js";

/**
 * The gate of a project built as a fork, held to its own promise (#1380).
 *
 * `scripts/project/gate.ts` says nothing of the core's gate is left out in
 * silence. That is a claim about two lists, and a list drifts the way the
 * gate's own did (#698): a step is added to the core's gate and no one decides
 * what a fork does with it; a pinned test is renamed and its entry goes on
 * excluding a file that is not there, while the file that is there runs red in
 * every fork. Both directions are held here, for the steps and for the files.
 *
 * What this cannot hold is that a fork's run is GREEN: that needs a fork.
 * `scripts/project/prove-gate.ts` builds one and runs the gate in it.
 */
const ROOT = process.cwd();
const PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

describe("every step of the core's gate has one decision", () => {
  it("decides each step once, and decides nothing the core's gate does not have", () => {
    // Both directions: a new core step with no decision, and a decision about
    // a step that has left the core's gate, which excludes nothing.
    expect(CORE_STEPS.map((step) => step.core)).toEqual(GATE.map((step) => step.id));
  });

  it("runs what it says it runs: a step decided `same` or `project` is in the project gate", () => {
    const run = new Set(PROJECT_GATE.map((step) => step.id));
    for (const decision of CORE_STEPS) {
      expect(run.has(decision.core), decision.core).toBe(
        decision.as === "same" || decision.as === "project",
      );
    }
    // The steps the core's gate does not have: the fork's own rule, first,
    // its own document (T82.3) and the client made from it (T82.4).
    expect(
      PROJECT_GATE.map((step) => step.id).filter((id) => !GATE.some((s) => s.id === id)),
    ).toEqual(["project:check", "project:openapi:check", "project:client"]);
    expect(PROJECT_GATE[0]!.id).toBe("project:check");
  });

  it("a step decided `same` is the core's npm script, and a project's form is not", () => {
    for (const decision of CORE_STEPS) {
      const step = PROJECT_GATE.find((candidate) => candidate.id === decision.core);
      if (decision.as === "same")
        expect(step!.command("v1"), decision.core).toBe(`npm run ${decision.core}`);
      if (decision.as === "project") {
        expect(step!.command("v1"), decision.core).not.toBe(`npm run ${decision.core}`);
      }
    }
  });

  it("says why, for every step it leaves out and every step it runs", () => {
    for (const decision of CORE_STEPS) {
      if (decision.as === "left-out" || decision.as === "merge-request")
        expect(decision.why.length, decision.core).toBeGreaterThan(40);
    }
    for (const step of PROJECT_GATE) expect(step.why.length, step.id).toBeGreaterThan(40);
  });

  it("hands the base to the steps that compare with it, and every command is a script that exists", () => {
    const withBase = PROJECT_GATE.filter((step) => step.command("v9.9.9").includes("v9.9.9"));
    expect(withBase.map((step) => step.id)).toEqual(["project:check", "db:check"]);
    for (const step of PROJECT_GATE) {
      const script = /^npm run ([a-z0-9:_-]+)/.exec(step.command("v1"))?.[1];
      if (step.id === "test") expect(step.command("v1")).toMatch(/^npx vitest run /);
      else expect(PACKAGE.scripts[script!], step.id).toBeDefined();
    }
    expect(PACKAGE.scripts["project:gate"]).toBe("tsx scripts/project/run-gate.ts");
  });
});

describe("spec:diff in a fork is run on the project's document (M82 T82.3, AC8)", () => {
  it("is decided as a merge request's step, comparing docs/projects/openapi.json with the base", () => {
    const decision = CORE_STEPS.find((step) => step.core === "spec:diff");
    expect(decision).toMatchObject({ as: "merge-request" });
    const command = decision?.as === "merge-request" ? decision.command : "";
    expect(command).toBe(
      "npm run spec:diff -- --file docs/projects/openapi.json --base $CI_MERGE_REQUEST_DIFF_BASE_SHA",
    );
    // The document it compares is held current by a step the gate runs.
    expect(PROJECT_GATE.map((step) => step.id)).toContain("project:openapi:check");
    expect(PACKAGE.scripts["project:openapi:check"]).toBe("tsx scripts/project/openapi.ts --check");
  });
});

describe("every test file left out is named, and still there to leave out", () => {
  it("names a file that exists, under a folder the suite runs, once", () => {
    const files = LEFT_OUT_TESTS.map((entry) => entry.file);
    expect(files.length).toBeGreaterThan(10);
    expect(new Set(files).size).toBe(files.length);
    for (const file of files) {
      expect(existsSync(join(ROOT, file)), `${file} is gone: its entry excludes nothing`).toBe(
        true,
      );
      expect(
        SUITE_FOLDERS.some((folder) => file.startsWith(`${folder}/`)),
        `${file} is not under a folder the suite runs, so leaving it out leaves nothing out`,
      ).toBe(true);
    }
  });

  it("🔴 still holds what its entry says it holds", () => {
    // A file that was rewritten to hold something else is no longer the pin
    // the entry describes, and may be one a fork can pass: read it again.
    for (const entry of LEFT_OUT_TESTS) {
      expect(
        readFileSync(join(ROOT, entry.file), "utf8").includes(entry.holds),
        `${entry.file} no longer says "${entry.holds}"`,
      ).toBe(true);
      expect(entry.why.length, entry.file).toBeGreaterThan(40);
    }
  });

  it("🔴 a `team` entry reads one of the core team's working files, or it is left out for nothing (#1460)", () => {
    // A file that reads none of them passes in a project's checkout, so
    // leaving it out denies a project a guard it can pass. And the reverse is
    // the proof's: `prove-gate.ts` removes the paths from a fork and holds each
    // `team` entry to going red.
    const team = LEFT_OUT_TESTS.filter((entry) => entry.kind === "team");
    expect(team.length).toBeGreaterThan(0);
    for (const entry of team) {
      const source = readFileSync(join(ROOT, entry.file), "utf8");
      expect(
        TEAM_PATHS.some((path) => source.includes(path)),
        `${entry.file} reads none of ${TEAM_PATHS.join(", ")}: it is no \`team\` file`,
      ).toBe(true);
    }
    // ... and a pin or a guard is not one: the kinds say why, and are not mixed.
    for (const entry of LEFT_OUT_TESTS.filter((candidate) => candidate.kind !== "team")) {
      expect(["pin", "guard"], entry.file).toContain(entry.kind);
    }
  });

  it("the suite's command leaves out each of them by name, and nothing else", () => {
    const command = suiteCommand();
    const excluded = [...command.matchAll(/--exclude (\S+)/g)].map((match) => match[1]!);
    expect(excluded).toEqual(LEFT_OUT_TESTS.map((entry) => entry.file));
    expect(command.startsWith(`npx vitest run ${SUITE_FOLDERS.join(" ")} `)).toBe(true);
    // The project's own folders are in it, and are the project's whole.
    expect(SUITE_FOLDERS).toEqual(expect.arrayContaining(["src/projects", "test/projects"]));
  });

  it("this file is not one of them: a fork holds its own gate's definition", () => {
    expect(LEFT_OUT_TESTS.map((entry) => entry.file)).not.toContain(
      "test/unit/project-gate.test.ts",
    );
  });
});

describe("the runner", () => {
  const run = (...args: string[]) =>
    spawnSync("npx", ["tsx", "scripts/project/run-gate.ts", ...args], {
      cwd: ROOT,
      encoding: "utf8",
    });

  it("lists what it runs and everything it leaves out, with the reason", () => {
    const listed = run("--list");
    expect(listed.status).toBe(0);
    for (const step of PROJECT_GATE) expect(listed.stdout).toContain(step.id);
    for (const entry of LEFT_OUT_TESTS) expect(listed.stdout).toContain(entry.file);
    for (const decision of CORE_STEPS) {
      if (decision.as === "left-out") expect(listed.stdout).toContain(decision.why);
    }
    // spec:diff is listed as run on a merge request, on the project's document.
    const onMergeRequest = listed.stdout.split("run on a merge request")[1] ?? "";
    expect(onMergeRequest.split("it does not run")[0]).toContain(
      "spec:diff                    npm run spec:diff -- --file docs/projects/openapi.json",
    );
  });

  it("refuses to run without the release the project is built on, or with a step it does not have", () => {
    // Bare, the runner runs the whole gate wherever `projects/project.json`
    // names the base (T82.2): in a fork that is this suite, run inside itself.
    // So the bare refusal is asserted where there is no project file, the
    // core; a fork's is held by test/unit/project-file.test.ts, on a scratch
    // repository.
    if (!existsSync(join(ROOT, "projects/project.json"))) expect(run().status).toBe(2);
    expect(run("--base", "v1; echo").status).toBe(2);
    const unknown = run("--base", "HEAD", "--step", "gen:inventory:check");
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('No step of the project gate is called "gen:inventory:check"');
  });

  it("runs by group, as a fork's pipeline does, and refuses a group it does not have (T82.7)", () => {
    const listed = run("--list");
    for (const step of PROJECT_GATE) {
      expect(listed.stdout).toMatch(new RegExp(`  ${step.id} +${step.group} +(?:npm run|npx) `));
    }
    const unknown = run("--base", "HEAD", "--group", "generators");
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain(
      `No group of the project gate is called "generators". It has: ${Object.keys(PROJECT_GROUPS).join(", ")}.`,
    );
    // What follows `--` reaches a shell, so it is plain words or nothing.
    const smuggled = run("--base", "HEAD", "--group", "contract", "--", "--out", "a;b");
    expect(smuggled.status).toBe(2);
    expect(smuggled.stderr).toContain("the arguments after -- must be plain words");
  });
}, 60_000);

describe("the groups a fork's pipeline runs (T82.7)", () => {
  it("are each a job's worth of steps: every step in one group, and every group with a step", () => {
    for (const step of PROJECT_GATE) {
      expect(Object.keys(PROJECT_GROUPS), step.id).toContain(step.group);
    }
    for (const group of Object.keys(PROJECT_GROUPS)) {
      expect(PROJECT_GATE.filter((step) => step.group === group).length, group).toBeGreaterThan(0);
    }
    // The check is alone, so it answers in seconds and nothing waits on a slower step.
    expect(PROJECT_GATE.filter((step) => step.group === "check").map((step) => step.id)).toEqual([
      "project:check",
    ]);
  });

  it("leave the modules to project:check when it runs, and check them otherwise", () => {
    const byGroup = (group: string) => PROJECT_GATE.filter((step) => step.group === group);
    expect(gateChecksModules(byGroup("check"))).toBe(false);
    expect(gateChecksModules(PROJECT_GATE)).toBe(false);
    expect(gateChecksModules(byGroup("static"))).toBe(true);
    expect(gateChecksModules(byGroup("suite"))).toBe(true);
    expect(gateChecksModules([{ id: "lint" }])).toBe(true);
  });

  it("hand a group's last step the caller's words, behind the `--` npm needs", () => {
    expect(withArguments("npm run project:client", ["--out", "client"])).toBe(
      "npm run project:client -- --out client",
    );
    expect(withArguments("npm run db:check -- --base v2.0.0", ["--verbose"])).toBe(
      "npm run db:check -- --base v2.0.0 --verbose",
    );
    expect(withArguments("npx vitest run test/unit", ["--bail=1"])).toBe(
      "npx vitest run test/unit --bail=1",
    );
    expect(withArguments("npm run lint", [])).toBe("npm run lint");
  });
});

describe("deps:check --project", () => {
  it("holds a project's files to a module's two rules, and no other file to anything", () => {
    const measured = {
      moduleInternals: [
        "src/controllers/content/a.ts -> src/services/case/b.ts",
        "src/projects/shop/lookups/service.ts -> src/repositories/wallet/wallet.repository.ts",
      ],
      tableReads: [
        "src/projects/shop/lookups/repository.ts -> Wallet",
        "src/repositories/content/c.ts -> EntryPrice",
      ],
    };
    expect(projectOffences(measured)).toEqual({
      internals: [
        "src/projects/shop/lookups/service.ts -> src/repositories/wallet/wallet.repository.ts",
      ],
      tables: ["src/projects/shop/lookups/repository.ts -> Wallet"],
    });
    expect(projectOffences({ moduleInternals: [], tableReads: [] })).toEqual({
      internals: [],
      tables: [],
    });
  });
});

describe("a project's entries in the core's listing guards (#1380)", () => {
  it("are the project's own file, which the core does not ship", async () => {
    expect(PROJECT_ENTRIES_FILE.startsWith("test/projects/")).toBe(true);
    // The core ships no project, and so no entries; a fork has both, and this
    // file runs in its gate too.
    if (PROJECT_MODULES.length === 0) {
      expect(existsSync(join(ROOT, PROJECT_ENTRIES_FILE))).toBe(false);
      expect(await projectGuardEntries()).toEqual({});
    }
  });

  it("name the project's files alone: a core file named by a project is refused", () => {
    expect(
      outsideTheProject({
        "src/projects/shop/lookups/settings.ts": "the project's own writer",
        "test/projects/shop/lookups.test.ts|orphans:manage": "the project's own test",
        "src/repositories/settings/setting.repository.ts": "a core file",
        "test/unit/x.test.ts|nope:manage": "a core test",
        "src/projectsx/a.ts": "a look-alike folder",
      }),
    ).toEqual([
      "src/repositories/settings/setting.repository.ts",
      "test/unit/x.test.ts|nope:manage",
      "src/projectsx/a.ts",
    ]);
    expect(outsideTheProject(undefined)).toEqual([]);
    // A single-row delete is named by its file and function.
    expect(
      outsideTheProject({
        "src/projects/shop/notes/storage/repository.ts :: deleteNote": "the project's",
        "src/repositories/menu/menu.repository.ts :: deleteMenu": "the core's",
      }),
    ).toEqual(["src/repositories/menu/menu.repository.ts :: deleteMenu"]);
  });

  it("answer collisions for the project's constraints alone, from the project's code (T82.8)", () => {
    const core = new Set(["Coupon[code]"]);
    expect(
      collisionAnswersOutsideTheProject(
        {
          "NotesEntry[userId+slug]": {
            answers: "409",
            decidedIn: "src/projects/shop/notes/note.service.ts",
          },
          "NotesTag[key]": { answers: "no-writer", why: "seeded by the project's migration" },
          "Coupon[code]": { answers: "upsert", why: "a project deciding for the core" },
          "NotesLabel[name]": {
            answers: "409",
            decidedIn: "src/services/coupon/coupon-admin.service.ts",
          },
        },
        core,
      ),
    ).toEqual(["Coupon[code]", "NotesLabel[name]"]);
    expect(collisionAnswersOutsideTheProject(undefined, core)).toEqual([]);
  });
});
