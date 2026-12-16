import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import semanticRelease from "semantic-release";
import { afterAll, describe, expect, it } from "vitest";
import { SBOM_FILE } from "../../../scripts/sbom/bom.js";
import { SPEC_ASSET } from "../../../scripts/spec-diff/release.js";
import {
  gitFixture,
  GIT_ENV,
  removeGitFixtures,
  type GitFixture,
} from "../../helpers/git-fixture.js";

/**
 * `.releaserc.json` run by semantic-release itself over fixture histories
 * (M74 T74.2 AC1–AC4, AC6, AC7, AC9; T74.3 AC5, AC7): a temporary repository
 * with a local bare remote, so the analyzer reads real tags and commits and
 * nothing reaches GitLab. It stands in for a merge-request dry run, which
 * cannot work: there semantic-release returns early, and the protected token
 * is absent.
 *
 * The GitLab plugin is left out of the run (it would call GitLab); its entry
 * is checked by loading the configuration. A local plugin's path is resolved
 * against this repository, as the release job's working directory would.
 */

const REPO = join(import.meta.dirname, "../../..");
const CONFIG = JSON.parse(readFileSync(join(REPO, ".releaserc.json"), "utf8")) as {
  branches: unknown[];
  tagFormat: string;
  plugins: (string | [string, Record<string, unknown>])[];
};
const pluginName = (plugin: (typeof CONFIG.plugins)[number]) =>
  Array.isArray(plugin) ? plugin[0] : plugin;
const OFFLINE = CONFIG.plugins
  .filter((plugin) => pluginName(plugin) !== "@semantic-release/gitlab")
  .map((plugin) =>
    typeof plugin === "string" && plugin.startsWith("./") ? resolve(REPO, plugin) : plugin,
  );

afterAll(removeGitFixtures);

/** What the configured analyzer and notes generators would release from `branch`. */
async function next(repo: GitFixture, branch: string) {
  repo.git("checkout", "-q", branch);
  const sink = new Writable({
    write: (_chunk, _encoding, done) => done(),
  }) as NodeJS.WriteStream;
  const result = await semanticRelease(
    {
      branches: CONFIG.branches as never,
      tagFormat: CONFIG.tagFormat,
      plugins: OFFLINE as never,
      repositoryUrl: repo.remote,
      dryRun: true,
      ci: false,
    },
    { cwd: repo.work, env: GIT_ENV, stdout: sink, stderr: sink },
  );
  return result ? { version: result.nextRelease.version, notes: result.nextRelease.notes } : null;
}

/** A repository whose `main` was released as `v1.0.0`, then carries `messages`. */
function released(...messages: string[]) {
  const repo = gitFixture();
  repo.commit("feat: the first release");
  repo.git("tag", "v1.0.0");
  for (const message of messages) repo.commit(message);
  repo.push();
  return repo;
}

const note = (kind: string, action: string, body: string) =>
  `---\nkind: ${kind}\naction: ${action}\n---\n\n${body}\n`;

describe(".releaserc.json", () => {
  it("uses the conventionalcommits preset in both plugins, then the upgrade notes, the SBOM, then a GitLab release (AC7)", () => {
    expect(CONFIG.plugins.map(pluginName)).toEqual([
      "@semantic-release/commit-analyzer",
      "@semantic-release/release-notes-generator",
      "./scripts/release/upgrade-notes.mjs",
      "./scripts/release/sbom.mjs",
      "@semantic-release/gitlab",
    ]);
    for (const plugin of CONFIG.plugins.slice(0, 2)) {
      expect((plugin as [string, { preset: string }])[1].preset).toBe("conventionalcommits");
    }
    expect(CONFIG.tagFormat).toBe("v${version}");
  });

  it("names a GitLab plugin that loads, with the steps that tag and publish", async () => {
    // @ts-expect-error -- the plugin ships no type declarations.
    const gitlab = (await import("@semantic-release/gitlab")) as Record<string, unknown>;
    expect(typeof gitlab.verifyConditions).toBe("function");
    expect(typeof gitlab.publish).toBe("function");
  });

  it("attaches the spec and the recipe schema to every release, where a job token can read them (M75 T75.1)", () => {
    const gitlab = CONFIG.plugins.find(
      (plugin) => pluginName(plugin) === "@semantic-release/gitlab",
    ) as [string, { assets: { path: string; label: string; target: string }[] }];
    expect(gitlab[1].assets).toEqual([
      { path: "docs/endpoints/openapi.json", label: SPEC_ASSET, target: "generic_package" },
      {
        path: "src/recipes/recipe.schema.json",
        label: "recipe.schema.json",
        target: "generic_package",
      },
      { path: SBOM_FILE, label: SBOM_FILE, target: "generic_package" },
    ]);
    // Committed, all but the SBOM, which the release writes (#1224, below).
    for (const asset of gitlab[1].assets.filter((asset) => asset.path !== SBOM_FILE)) {
      expect(existsSync(join(REPO, asset.path)), asset.path).toBe(true);
    }
  });

  it("writes the SBOM it attaches in a step that runs before the tag, and before the upload (#1224)", async () => {
    // semantic-release runs `prepare` once the version is known, then tags,
    // then `publish`, where the GitLab plugin uploads the assets.
    const names = CONFIG.plugins.map(pluginName);
    expect(names.indexOf("./scripts/release/sbom.mjs")).toBeLessThan(
      names.indexOf("@semantic-release/gitlab"),
    );
    const step = (await import(resolve(REPO, "scripts/release/sbom.mjs"))) as Record<
      string,
      unknown
    >;
    expect(Object.keys(step)).toEqual(["prepare"]);
  });

  it("writes on no issue: not for a release that resolves it, not for one that fails (M75 T75.3)", () => {
    // The plugin's defaults comment on every issue and merge request a release
    // names. rc.1 named the whole history: 140 comments, then GitLab's 429
    // failed a job whose release was already published.
    const gitlab = CONFIG.plugins.find(
      (plugin) => pluginName(plugin) === "@semantic-release/gitlab",
    ) as [string, Record<string, unknown>];
    // The `…Condition` keys: `successComment: false` and `failTitle: false`
    // still work, and the plugin calls them deprecated in the job's log.
    expect(gitlab[1]).toMatchObject({
      successCommentCondition: false,
      failCommentCondition: false,
    });
    for (const old of ["successComment", "failComment", "failTitle"]) {
      expect(gitlab[1], old).not.toHaveProperty(old);
    }
  });

  it("declares main, next as rc, and the N.N.x maintenance branches (AC9)", () => {
    expect(CONFIG.branches).toEqual([
      { name: "+([0-9]).+([0-9]).x" },
      "main",
      { name: "next", prerelease: "rc" },
    ]);
  });
});

describe("the next version, over fixture histories (AC6)", () => {
  it("is a patch after only fixes, and the notes list them (AC1)", async () => {
    const release = await next(released("fix: the first fix", "fix(cart): the second fix"), "main");
    expect(release?.version).toBe("1.0.1");
    expect(release?.notes).toContain("the first fix");
    expect(release?.notes).toContain("the second fix");
    expect(release?.notes).not.toContain("Upgrade notes");
  }, 60_000);

  it("is a minor after a feature, and a major after a breaking change (AC2)", async () => {
    expect((await next(released("fix: a fix", "feat: a feature"), "main"))?.version).toBe("1.1.0");
    expect(
      (await next(released("fix: a fix\n\nBREAKING CHANGE: the old shape is gone"), "main"))
        ?.version,
    ).toBe("2.0.0");
  }, 60_000);

  it("is a major after `feat!:` with no footer, which the default preset cannot read (AC7)", async () => {
    expect((await next(released("feat!: a breaking feature"), "main"))?.version).toBe("2.0.0");
  }, 60_000);

  it("is an rc on next (AC3)", async () => {
    const repo = released();
    repo.git("checkout", "-q", "-b", "next");
    repo.commit("feat: a feature on next");
    repo.push();
    expect((await next(repo, "next"))?.version).toBe("1.1.0-rc.1");
  }, 60_000);

  it("is nothing when no commit is releasable, and says so by returning none (AC4)", async () => {
    expect(
      await next(released("docs: a page", "chore: a tidy", "test: a test"), "main"),
    ).toBeNull();
  }, 60_000);

  it("is the next 1.1.Z for a fix on 1.1.x after 1.3.0 exists (AC9)", async () => {
    const repo = gitFixture();
    repo.commit("feat: the first release");
    repo.git("tag", "v1.0.0");
    repo.commit("feat: one");
    repo.git("tag", "v1.1.0");
    repo.git("branch", "1.1.x");
    repo.commit("feat: two");
    repo.git("tag", "v1.2.0");
    repo.commit("feat: three");
    repo.git("tag", "v1.3.0");
    repo.git("checkout", "-q", "1.1.x");
    repo.commit("fix: a backported fix");
    repo.git("checkout", "-q", "main");
    repo.push();
    expect((await next(repo, "1.1.x"))?.version).toBe("1.1.1");
  }, 60_000);

  it("would make the first stable release 1.0.0: why the job's guard exists (AC8)", async () => {
    const repo = gitFixture();
    repo.commit("feat: everything so far");
    repo.push();
    expect((await next(repo, "main"))?.version).toBe("1.0.0");
  }, 60_000);
});

describe("the upgrade notes in the release (T74.3)", () => {
  it("carries every note added since the previous release, required first (AC5)", async () => {
    const repo = released();
    repo.change("feat: a column", {
      "docs/upgrade-notes/widgets-code.md": note(
        "migration",
        "none",
        "Adds `widgets.code`, nullable.",
      ),
      "docs/upgrade-notes/README.md": "# Upgrade notes\n",
    });
    repo.change("fix: an env value", {
      "docs/upgrade-notes/smtp-password-key.md": note(
        "env",
        "required",
        "Set `SMTP_PASSWORD_KEY` before upgrading.\n\nThe old value is refused.",
      ),
    });
    repo.push();
    const notes = (await next(repo, "main"))!.notes ?? "";
    const at = (text: string) => notes.indexOf(text);
    expect(at("### Upgrade notes")).toBeGreaterThan(at("### Features"));
    expect(at("#### Action required")).toBeLessThan(at("#### No action needed"));
    expect(at("`smtp-password-key`")).toBeGreaterThan(at("#### Action required"));
    expect(at("`smtp-password-key`")).toBeLessThan(at("#### No action needed"));
    expect(at("`widgets-code`")).toBeGreaterThan(at("#### No action needed"));
    expect(notes).toContain(
      "  Set `SMTP_PASSWORD_KEY` before upgrading.\n\n  The old value is refused.",
    );
    expect(notes).not.toContain("README");
  }, 60_000);

  it("leaves out a note added before the previous release, even when it changed since (AC7)", async () => {
    const repo = gitFixture();
    repo.change("feat: the first release", {
      "docs/upgrade-notes/old-note.md": note("migration", "none", "Released with 1.0.0."),
    });
    repo.git("tag", "v1.0.0");
    repo.change("fix: a fix, and the old note reworded", {
      "docs/upgrade-notes/old-note.md": note("migration", "none", "Released with 1.0.0, reworded."),
      "docs/upgrade-notes/new-note.md": note("module", "none", "Added after 1.0.0."),
    });
    repo.push();
    const notes = (await next(repo, "main"))!.notes ?? "";
    expect(notes).toContain("`new-note`");
    expect(notes).not.toContain("old-note");
  }, 60_000);

  it("fails the release on a malformed note rather than leaving it out", async () => {
    const repo = released();
    repo.change("fix: a fix", {
      "docs/upgrade-notes/broken.md": note("migration", "required", ""),
    });
    repo.push();
    await expect(next(repo, "main")).rejects.toThrow(
      /broken\.md: action is required and the body is empty/,
    );
  }, 60_000);
});
