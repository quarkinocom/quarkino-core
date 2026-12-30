import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkHygiene,
  ensureHistory,
  inputFrom,
  moduleIdentity,
  moduleIdentityIn,
} from "../../../scripts/release/hygiene.js";
import {
  gitFixture,
  removeGitFixtures,
  shallowClone,
  type GitFixture,
} from "../../helpers/git-fixture.js";

/**
 * `release:hygiene` over fixture ranges (M74 T74.3 AC1–AC4, AC6): a real
 * repository, a base commit, and the merge request's commits after it.
 */

const REPO = join(import.meta.dirname, "../../..");
afterAll(removeGitFixtures);

const note = (kind: string, action: string, body = "What changed, and what to do.") =>
  `---\nkind: ${kind}\naction: ${action}\n---\n\n${body}\n`;
const manifest = (id: string, dependsOn: string[], extra = "") =>
  `import { defineModule } from "../define.js";\n\nexport const m = defineModule({\n  id: ${JSON.stringify(id)},\n  dependsOn: ${JSON.stringify(dependsOn)},${extra}\n});\n`;

/** A repository at its base commit, with a migration, an env schema and one module. */
function base(): { repo: GitFixture; base: string } {
  const repo = gitFixture();
  const sha = repo.change("chore: the base", {
    "prisma/migrations/20260101000000_init/migration.sql": "CREATE TABLE t (id int);\n",
    "src/config/env.schema.ts": "export const schema = {};\n",
    "src/modules/content/module.ts": manifest("content", []),
    "src/modules/kernel/module.ts": "export const KERNEL = defineKernel({});\n",
    "docs/upgrade-notes/README.md": "# Upgrade notes\n",
    "src/app.ts": "export {};\n",
  });
  return { repo, base: sha };
}

const check = (repo: GitFixture, sha: string, labels: string[] | null = []) =>
  checkHygiene({ cwd: repo.work, base: sha, head: "HEAD", labels });

describe("the breaking-change label and the breaking marker (AC1)", () => {
  it("fails a label with no marker, naming the label", async () => {
    const { repo, base: sha } = base();
    repo.commit("feat: a feature");
    repo.commit("fix: a fix");
    expect(await check(repo, sha, ["breaking-change", "area::dx"])).toEqual([
      expect.stringMatching(
        /^The merge request is labelled breaking-change, and none of its 2 commit\(s\) carries a breaking marker/,
      ),
    ]);
  });

  it("fails a marker with no label, naming each marked commit, by `!` or by footer", async () => {
    const { repo, base: sha } = base();
    const bang = repo.commit("feat(api)!: drop the v0 shape");
    repo.commit("fix: a fix");
    const footer = repo.commit("refactor: rename\n\nBREAKING CHANGE: `foo` is now `bar`");
    const [finding] = await check(repo, sha, ["area::dx"]);
    expect(finding).toBe(
      `${bang.slice(0, 8)} feat(api)!: drop the v0 shape; ${footer.slice(0, 8)} refactor: rename: ` +
        "a breaking marker, and the merge request is not labelled breaking-change. Add the label " +
        "(docs/api-versioning.md), or drop the marker. The label is read when the pipeline is " +
        "created: run a new one after changing it.",
    );
  });

  it("passes a label with its marker", async () => {
    const { repo, base: sha } = base();
    repo.commit("feat!: drop the v0 shape");
    expect(await check(repo, sha, ["breaking-change"])).toEqual([]);
  });

  it("compares nothing where there are no labels to read, as in the merge queue", async () => {
    const { repo, base: sha } = base();
    repo.commit("feat!: drop the v0 shape");
    expect(await check(repo, sha, null)).toEqual([]);
    expect(await check(repo, sha, [])).toHaveLength(1);
  });

  it("reads the range as the release would: a reverted breaking commit breaks nothing", async () => {
    const { repo, base: sha } = base();
    const breaking = repo.commit("feat!: drop the v0 shape");
    repo.commit(`revert: feat!: drop the v0 shape\n\nThis reverts commit ${breaking}.`);
    expect(await check(repo, sha)).toEqual([]);
  });
});

describe("the upgrade notes (AC2–AC4)", () => {
  it("fails a migration with no note, naming it (AC2)", async () => {
    const { repo, base: sha } = base();
    repo.change("feat: widgets", {
      "prisma/migrations/20260201000000_widgets/migration.sql": "CREATE TABLE w (id int);\n",
    });
    expect(await check(repo, sha)).toEqual([
      "The merge request adds the migration 20260201000000_widgets, and adds no upgrade note of " +
        "kind: migration (docs/upgrade-notes/README.md).",
    ]);
  });

  it("passes it with a note of that kind, and not with a note of another", async () => {
    const { repo, base: sha } = base();
    repo.change("feat: widgets", {
      "prisma/migrations/20260201000000_widgets/migration.sql": "CREATE TABLE w (id int);\n",
      "docs/upgrade-notes/widgets.md": note("env", "none"),
    });
    expect(await check(repo, sha)).toHaveLength(1);
    repo.change("docs: the right kind", {
      "docs/upgrade-notes/widgets-table.md": note("migration", "none"),
    });
    expect(await check(repo, sha)).toEqual([]);
  });

  it("fails a required note with an empty body (AC3)", async () => {
    const { repo, base: sha } = base();
    repo.change("feat: widgets", {
      "prisma/migrations/20260201000000_widgets/migration.sql": "CREATE TABLE w (id int);\n",
      "docs/upgrade-notes/widgets.md": note("migration", "required", ""),
    });
    expect(await check(repo, sha)).toEqual([
      "docs/upgrade-notes/widgets.md: action is required and the body is empty: say what the " +
        "operator must do",
      "The merge request adds the migration 20260201000000_widgets, and adds no upgrade note of " +
        "kind: migration (docs/upgrade-notes/README.md).",
    ]);
  });

  it("requires an env note for a change to the env schema", async () => {
    const { repo, base: sha } = base();
    repo.change("feat: a setting", {
      "src/config/env.schema.ts": "export const schema = { A: 1 };\n",
    });
    expect(await check(repo, sha)).toEqual([
      "The merge request changes src/config/env.schema.ts, and adds no upgrade note of kind: env " +
        "(docs/upgrade-notes/README.md).",
    ]);
  });

  it("requires a module note for a changed id or dependsOn, or a module added or removed", async () => {
    const cases: Record<string, string | null>[] = [
      { "src/modules/content/module.ts": manifest("cms", []) },
      { "src/modules/content/module.ts": manifest("content", ["kernel_extra"]) },
      { "src/modules/shop/module.ts": manifest("shop", ["content"]) },
      { "src/modules/content/module.ts": null },
    ];
    for (const files of cases) {
      const { repo, base: sha } = base();
      repo.change("feat: a module change", files);
      expect(await check(repo, sha), JSON.stringify(files)).toEqual([
        expect.stringMatching(
          /^The merge request changes the id or dependsOn of the module in src\/modules\/(content|shop)\/, and adds no upgrade note of kind: module/,
        ),
      ]);
    }
  });

  it("reads a module's identity from its light half, so moving it there changes nothing (D76.4)", async () => {
    const { repo, base: sha } = base();
    const unit = (dependsOn: string[]) =>
      `import type { UnitInput } from "../types.js";\n\nexport const CONTENT_UNIT = {\n  id: "content",\n  dependsOn: ${JSON.stringify(dependsOn)},\n} satisfies UnitInput;\n`;
    repo.change("refactor: the manifest split into its light half", {
      "src/modules/content/unit.ts": unit([]),
      "src/modules/content/module.ts":
        'import { CONTENT_UNIT } from "./unit.js";\n\nexport const m = defineModule({ ...CONTENT_UNIT, routes: [] });\n',
    });
    expect(await check(repo, sha)).toEqual([]);

    const split = repo.git("rev-parse", "HEAD").trim();
    repo.change("feat: content depends on commerce", {
      "src/modules/content/unit.ts": unit(["commerce"]),
    });
    expect(await check(repo, split)).toEqual([
      expect.stringMatching(
        /^The merge request changes the id or dependsOn of the module in src\/modules\/content\/, and adds no upgrade note of kind: module/,
      ),
    ]);
  });

  it("requires nothing when a manifest changes elsewhere, or only reorders dependsOn", async () => {
    const { repo } = base();
    repo.change("feat: two dependencies", {
      "src/modules/content/module.ts": manifest("content", ["a", "b"]),
      "docs/upgrade-notes/content-depends.md": note("module", "none"),
    });
    const second = repo.git("rev-parse", "HEAD").trim();
    repo.change("refactor: routes, and the dependencies reordered", {
      "src/modules/content/module.ts": manifest("content", ["b", "a"], "\n  routes: [],"),
      "src/modules/kernel/module.ts": "export const KERNEL = defineKernel({ routes: [] });\n",
    });
    expect(await check(repo, second)).toEqual([]);
  });

  it("passes a range that touches none of the triggers, without asking for anything (AC4)", async () => {
    const { repo, base: sha } = base();
    repo.change("feat: an endpoint", { "src/app.ts": "export const x = 1;\n" });
    repo.change("docs: a page", { "docs/page.md": "A page.\n" });
    repo.change("docs: the notes README", { "docs/upgrade-notes/README.md": "# Notes\n\nMore.\n" });
    expect(await check(repo, sha)).toEqual([]);
  });

  it("still refuses a malformed note the range edits, though no trigger asks for one", async () => {
    const { repo, base: sha } = base();
    repo.change("docs: a note", { "docs/upgrade-notes/old.md": note("migration", "none") });
    const second = repo.git("rev-parse", "HEAD").trim();
    repo.change("docs: the note, broken", {
      "docs/upgrade-notes/old.md": note("migration", "later"),
    });
    expect(await check(repo, second)).toEqual([
      'docs/upgrade-notes/old.md: action is "later", not one of required, none',
    ]);
    expect(sha).not.toBe(second);
  });
});

describe("the catalogue of extension points (M76 T76.7 AC3)", () => {
  const CATALOGUE = "docs/extension-points.json";
  const catalogue = (...points: [id: string, kind: string, stability: string][]) =>
    `${JSON.stringify({ points: points.map(([id, kind, stability]) => ({ id, kind, stability })) })}\n`;
  const STABLE: [string, string, string] = ["kernel.navGroups", "slot", "stable"];
  const OLD: [string, string, string] = ["content.entry.old", "filter", "deprecated"];
  const TRIAL: [string, string, string] = ["commerce.price.adjust", "filter", "experimental"];
  const from = (...points: [string, string, string][]) => {
    const { repo } = base();
    const sha = repo.change("chore: the catalogue", { [CATALOGUE]: catalogue(...points) });
    return { repo, sha };
  };

  it("fails a stable point removed with no breaking marker, naming it", async () => {
    const { repo, sha } = from(STABLE, TRIAL);
    repo.change("refactor: drop the slot", { [CATALOGUE]: catalogue(TRIAL) });
    expect(await check(repo, sha)).toEqual([
      expect.stringMatching(
        /^In docs\/extension-points\.json, the stable extension point kernel\.navGroups is removed, and no commit carries a breaking marker/,
      ),
    ]);
  });

  it("fails a deprecated point removed, a kind changed, and a stable point made experimental", async () => {
    const { repo, sha } = from(STABLE, OLD, ["kernel.http.notFound", "decoratable", "stable"]);
    repo.change("refactor: three changes", {
      [CATALOGUE]: catalogue(
        ["kernel.navGroups", "slot", "experimental"],
        ["kernel.http.notFound", "strategy", "stable"],
      ),
    });
    const [finding, ...rest] = await check(repo, sha);
    expect(rest).toEqual([]);
    expect(finding).toContain("the stable extension point kernel.navGroups becomes experimental");
    expect(finding).toContain("the deprecated extension point content.entry.old is removed");
    expect(finding).toContain("the stable extension point kernel.http.notFound changes kind");
  });

  it("passes the same removal in a breaking range, with its label", async () => {
    const { repo, sha } = from(STABLE, TRIAL);
    repo.change("refactor!: drop the slot", { [CATALOGUE]: catalogue(TRIAL) });
    expect(await check(repo, sha, ["breaking-change"])).toEqual([]);
  });

  it("passes a stable point deprecated, a point added, and a point made stable", async () => {
    const { repo, sha } = from(STABLE, TRIAL);
    repo.change("feat: the catalogue moves forward", {
      [CATALOGUE]: catalogue(
        ["kernel.navGroups", "slot", "deprecated"],
        ["commerce.price.adjust", "filter", "stable"],
        ["kernel.new.point", "event", "experimental"],
      ),
    });
    expect(await check(repo, sha)).toEqual([]);
  });

  it("asks an experimental point's removal for a module note, and takes one", async () => {
    const { repo, sha } = from(STABLE, TRIAL);
    repo.change("refactor: drop the trial point", { [CATALOGUE]: catalogue(STABLE) });
    expect(await check(repo, sha)).toEqual([
      expect.stringMatching(
        /^The merge request removes the experimental extension point commerce\.price\.adjust, and adds no upgrade note of kind: module/,
      ),
    ]);
    repo.change("docs: the note", {
      "docs/upgrade-notes/price-adjust-gone.md": note("module", "required"),
    });
    expect(await check(repo, sha)).toEqual([]);
  });

  it("compares nothing where the base has no catalogue, and fails one that went", async () => {
    const { repo, base: sha } = base();
    repo.change("feat: the first catalogue", { [CATALOGUE]: catalogue(STABLE) });
    expect(await check(repo, sha)).toEqual([]);
    const withIt = repo.git("rev-parse", "HEAD").trim();
    repo.change("chore: lose it", { [CATALOGUE]: null });
    expect(await check(repo, withIt)).toEqual([
      "docs/extension-points.json is removed or unreadable: run `npm run gen:extension-points`.",
    ]);
  });
});

describe("the range, however deep the clone (AC6)", () => {
  it("deepens a 20-deep clone to check all 25 commits, the only marker in the first", async () => {
    const { repo, base: sha } = base();
    repo.commit("feat!: the one breaking change");
    for (let n = 2; n <= 25; n++) repo.commit(`fix: fix number ${n}`);
    repo.push();
    const clone = shallowClone(repo, 20);
    expect(clone.git("rev-list", "--count", "HEAD").trim()).toBe("20");

    ensureHistory(clone.work, sha, "HEAD");
    expect(clone.git("rev-parse", "--is-shallow-repository").trim()).toBe("false");
    const findings = await check(clone, sha);
    expect(findings).toEqual([
      expect.stringContaining("feat!: the one breaking change: a breaking marker"),
    ]);
    expect(await check(clone, sha, ["breaking-change"])).toEqual([]);
  });

  it("🔴 deepens a clone that holds the base and not the range: a branch that merged its target near its tip", async () => {
    const { repo } = base();
    repo.git("checkout", "-q", "-b", "feature");
    repo.commit("feat!: the one breaking change");
    for (let n = 2; n <= 30; n++) repo.commit(`fix: fix number ${n}`);
    repo.git("checkout", "-q", "main");
    const target = repo.commit("feat: the target moved");
    repo.git("checkout", "-q", "feature");
    repo.git("merge", "-q", "--no-ff", "-m", "Merge main into feature", "main");
    repo.commit("docs: after the merge");
    repo.push();
    const clone = shallowClone(repo, 20, "feature");
    // The base is here, one step from the tip through the merge, and the
    // branch's own first commits are not: the marker is among them.
    expect(clone.git("merge-base", "--is-ancestor", target, "HEAD")).toBe("");
    expect(clone.git("log", "--format=%s", `${target}..HEAD`)).not.toContain("feat!:");

    ensureHistory(clone.work, target, "HEAD");
    expect(clone.git("log", "--format=%s", `${target}..HEAD`)).toContain("feat!:");
    expect(await check(clone, target, ["breaking-change"])).toEqual([]);
  });

  it("leaves a shallow clone shallow when it is cut below the base", () => {
    const { repo } = base();
    for (let n = 1; n <= 30; n++) repo.commit(`fix: before the base ${n}`);
    const from = repo.git("rev-parse", "HEAD").trim();
    for (let n = 1; n <= 5; n++) repo.commit(`fix: in the range ${n}`);
    repo.push();
    const clone = shallowClone(repo, 20);
    ensureHistory(clone.work, from, "HEAD");
    expect(clone.git("rev-parse", "--is-shallow-repository").trim()).toBe("true");
    expect(clone.git("rev-list", "--count", `${from}..HEAD`).trim()).toBe("5");
  });

  it("refuses a base that is not an ancestor, rather than checking part of the range", () => {
    const { repo } = base();
    repo.git("checkout", "-q", "-b", "elsewhere");
    const elsewhere = repo.commit("chore: on another branch");
    repo.git("checkout", "-q", "main");
    repo.commit("feat: on main");
    expect(() => ensureHistory(repo.work, elsewhere, "HEAD")).toThrow(
      `the merge base ${elsewhere} is not an ancestor of HEAD in this clone`,
    );
  });
});

describe("inputFrom", () => {
  it("reads the merge request pipeline's variables, and lets arguments override them", () => {
    const env = {
      CI_MERGE_REQUEST_DIFF_BASE_SHA: "abc",
      CI_MERGE_REQUEST_LABELS: "area::dx,breaking-change",
    };
    expect(inputFrom([], env)).toEqual({ base: "abc", labels: ["area::dx", "breaking-change"] });
    expect(inputFrom(["--base", "origin/main", "--labels", ""], env)).toEqual({
      base: "origin/main",
      labels: [],
    });
    expect(inputFrom([], { CI_MERGE_REQUEST_LABELS: "" })).toEqual({ labels: [] });
    // The merge queue has no labels to read, which is not "no label".
    expect(inputFrom([], {})).toEqual({ labels: null });
  });
});

describe("moduleIdentity", () => {
  it("reads every first-party manifest statically: the kernel has none, each module its own id", () => {
    const dirs = readdirSync(join(REPO, "src/modules"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const read = dirs.map((dir) => [
      dir,
      moduleIdentityIn(`src/modules/${dir}`, (path) =>
        existsSync(join(REPO, path)) ? readFileSync(join(REPO, path), "utf8") : undefined,
      )?.id ?? null,
    ]);
    expect(read).toEqual(dirs.map((dir) => [dir, dir === "kernel" ? null : dir]));
  });

  it("refuses an id or dependsOn it cannot read from the source", () => {
    const source = 'const ID = "x";\ndefineModule({ id: ID, dependsOn: [] });\n';
    expect(() => moduleIdentity("src/modules/x/module.ts", source)).toThrow(
      "src/modules/x/module.ts: the module's id and dependsOn are not literals",
    );
  });
});
