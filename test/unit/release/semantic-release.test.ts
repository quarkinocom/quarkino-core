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
 * nothing reaches GitHub. It stands in for a pull-request dry run, which
 * cannot work: there semantic-release returns early, and the token is absent.
 *
 * The GitHub plugin is left out of the run (it would call GitHub); its entry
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
  .filter((plugin) => pluginName(plugin) !== "@semantic-release/github")
  .map((plugin) => {
    const local = (name: string) => (name.startsWith("./") ? resolve(REPO, name) : name);
    return Array.isArray(plugin) ? [local(plugin[0]), plugin[1]] : local(plugin);
  });

afterAll(removeGitFixtures);

/**
 * What the configured analyzer and notes generators would release from `branch`.
 * semantic-release refuses a configuration whose release branch is not on the
 * remote, so `stable` is pushed at `main`'s head when the fixture has none.
 */
async function next(repo: GitFixture, branch: string) {
  if (repo.git("ls-remote", "--heads", "origin", "stable").trim() === "") {
    repo.git("push", "-q", "origin", "main:refs/heads/stable");
  }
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
  it("uses the conventionalcommits preset in both plugins, then the upgrade notes, the SBOM, then a GitHub release (AC7)", () => {
    expect(CONFIG.plugins.map(pluginName)).toEqual([
      "@semantic-release/commit-analyzer",
      "./scripts/release/notes.mjs",
      "./scripts/release/upgrade-notes.mjs",
      "./scripts/release/sbom.mjs",
      "@semantic-release/github",
    ]);
    for (const plugin of CONFIG.plugins.slice(0, 2)) {
      expect((plugin as [string, { preset: string }])[1].preset).toBe("conventionalcommits");
    }
    expect(CONFIG.tagFormat).toBe("v${version}");
  });

  it("names a GitHub plugin that loads, with the steps that tag and publish", async () => {
    // @ts-expect-error -- the plugin ships no type declarations.
    const github = (await import("@semantic-release/github")) as Record<string, unknown>;
    expect(typeof github.verifyConditions).toBe("function");
    expect(typeof github.publish).toBe("function");
  });

  it("attaches the spec, the recipe schema and the SBOM to every release, by name (M75 T75.1)", () => {
    const github = CONFIG.plugins.find(
      (plugin) => pluginName(plugin) === "@semantic-release/github",
    ) as [string, { assets: { path: string; name: string; label: string }[] }];
    expect(github[1].assets).toEqual([
      { path: "docs/endpoints/openapi.json", name: SPEC_ASSET, label: SPEC_ASSET },
      {
        path: "src/recipes/recipe.schema.json",
        name: "recipe.schema.json",
        label: "recipe.schema.json",
      },
      { path: SBOM_FILE, name: SBOM_FILE, label: SBOM_FILE },
    ]);
    // Committed, all but the SBOM, which the release writes (#1224, below).
    for (const asset of github[1].assets.filter((asset) => asset.path !== SBOM_FILE)) {
      expect(existsSync(join(REPO, asset.path)), asset.path).toBe(true);
    }
  });

  it("writes the SBOM it attaches in a step that runs before the tag, and before the upload (#1224)", async () => {
    // semantic-release runs `prepare` once the version is known, then tags,
    // then `publish`, where the GitHub plugin uploads the assets.
    const names = CONFIG.plugins.map(pluginName);
    expect(names.indexOf("./scripts/release/sbom.mjs")).toBeLessThan(
      names.indexOf("@semantic-release/github"),
    );
    const step = (await import(resolve(REPO, "scripts/release/sbom.mjs"))) as Record<
      string,
      unknown
    >;
    expect(Object.keys(step)).toEqual(["prepare"]);
  });

  it("writes on no issue and labels none: not for a release that resolves it, not for one that fails (M75 T75.3)", () => {
    // The plugin's defaults comment on every issue and pull request a release
    // names. A private rc named the whole history: 140 comments, then a 429
    // failed a job whose release was already published.
    const github = CONFIG.plugins.find(
      (plugin) => pluginName(plugin) === "@semantic-release/github",
    ) as [string, Record<string, unknown>];
    // The `…Condition` keys: `successComment: false` and `failComment: false`
    // still work, and the plugin calls them deprecated in the job's log.
    expect(github[1]).toMatchObject({
      successCommentCondition: false,
      failCommentCondition: false,
      releasedLabels: false,
    });
    for (const old of ["successComment", "failComment", "failTitle"]) {
      expect(github[1], old).not.toHaveProperty(old);
    }
  });

  it("declares the N.N.x maintenance branches, stable, and main as rc on the default channel (AC9)", () => {
    expect(CONFIG.branches).toEqual([
      { name: "+([0-9]).+([0-9]).x" },
      { name: "stable" },
      { name: "main", prerelease: "rc", channel: false },
    ]);
  });
});

describe("the public line: candidates on main, from 1.0.0-rc.1", () => {
  it("starts at 1.0.0-rc.1 with no tag at all, after a feature or a fix", async () => {
    for (const message of ["feat: everything so far", "fix: everything so far"]) {
      const repo = gitFixture();
      repo.commit(message);
      repo.push();
      expect((await next(repo, "main"))?.version).toBe("1.0.0-rc.1");
    }
  }, 60_000);

  it("is nothing with no tag and no releasable commit: the first release needs a feat or a fix", async () => {
    const repo = gitFixture();
    repo.commit("baseline");
    repo.push();
    expect(await next(repo, "main")).toBeNull();
  }, 60_000);

  it("counts a candidate up, whatever the commit, and never leaves the line on its own", async () => {
    for (const message of ["fix: a fix", "feat: a feature", "feat!: a break"]) {
      const repo = gitFixture();
      repo.commit("feat: the first candidate");
      repo.git("tag", "v1.0.0-rc.1");
      repo.commit(message);
      repo.push();
      expect((await next(repo, "main"))?.version, message).toBe("1.0.0-rc.2");
    }
  }, 60_000);

  it("reads a tag made by hand, with no semantic-release note, as the last release (channel false)", async () => {
    const repo = gitFixture();
    repo.commit("feat: the first candidate");
    repo.git("tag", "-a", "v1.0.0-rc.4", "-m", "made by hand");
    repo.commit("fix: a fix");
    repo.push();
    expect((await next(repo, "main"))?.version).toBe("1.0.0-rc.5");
  }, 60_000);

  it("is an rc of the next version on main once a stable release exists", async () => {
    const repo = released();
    repo.commit("feat: a feature on main");
    repo.push();
    expect((await next(repo, "main"))?.version).toBe("1.1.0-rc.1");
  }, 60_000);
});

/** `next` on `stable`, moved to `main`'s head: how a stable release is cut. */
async function nextStable(repo: GitFixture) {
  repo.git("push", "-q", "-f", "origin", "main:refs/heads/stable");
  repo.git("fetch", "-q", "origin");
  repo.git("checkout", "-q", "-B", "stable", "origin/stable");
  return next(repo, "stable");
}

describe("the next version on stable, over fixture histories (AC6)", () => {
  it("is a patch after only fixes, and the notes list them (AC1)", async () => {
    const release = await nextStable(released("fix: the first fix", "fix(cart): the second fix"));
    expect(release?.version).toBe("1.0.1");
    expect(release?.notes).toContain("the first fix");
    expect(release?.notes).toContain("the second fix");
    expect(release?.notes).not.toContain("Upgrade notes");
  }, 60_000);

  it("is a minor after a feature, and a major after a breaking change (AC2)", async () => {
    expect((await nextStable(released("fix: a fix", "feat: a feature")))?.version).toBe("1.1.0");
    expect(
      (await nextStable(released("fix: a fix\n\nBREAKING CHANGE: the old shape is gone")))?.version,
    ).toBe("2.0.0");
  }, 60_000);

  it("is a major after `feat!:` with no footer, which the default preset cannot read (AC7)", async () => {
    expect((await nextStable(released("feat!: a breaking feature")))?.version).toBe("2.0.0");
  }, 60_000);

  it("is nothing when no commit is releasable, and says so by returning none (AC4)", async () => {
    const repo = released("docs: a page", "chore: a tidy", "test: a test");
    expect(await nextStable(repo)).toBeNull();
    expect(await next(repo, "main")).toBeNull();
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
    repo.git("push", "-q", "origin", "main:refs/heads/stable");
    expect((await next(repo, "1.1.x"))?.version).toBe("1.1.1");
  }, 60_000);

  it("would make the first stable release 1.0.0 after any candidates: why the guard exists (AC8)", async () => {
    const repo = gitFixture();
    repo.commit("feat: everything so far");
    repo.git("tag", "v1.0.0-rc.3");
    repo.commit("fix: one more");
    repo.push();
    expect((await nextStable(repo))?.version).toBe("1.0.0");
  }, 60_000);
});

describe("the upgrade notes in the release (T74.3)", () => {
  it("lists none in the first release, which nothing upgrades to, and says why", async () => {
    const repo = gitFixture();
    repo.change("feat: everything so far", {
      "docs/upgrade-notes/widgets-code.md": note("migration", "required", "Adds `widgets.code`."),
    });
    repo.push();
    const notes = (await next(repo, "main"))!.notes ?? "";
    expect(notes).toContain("### Upgrade notes");
    expect(notes).toContain("there is no earlier release to upgrade from");
    expect(notes).not.toContain("widgets-code");
  }, 60_000);

  it("carries into the stable 1.0.0 every note added since the first candidate, none from before it", async () => {
    const repo = gitFixture();
    repo.change("feat: the private line", {
      "docs/upgrade-notes/private-line.md": note("migration", "none", "Before the public line."),
    });
    repo.git("tag", "v1.0.0-rc.1");
    repo.change("fix: during the candidates", {
      "docs/upgrade-notes/during-rc.md": note("env", "required", "Set `X` before upgrading."),
    });
    repo.git("tag", "v1.0.0-rc.2");
    repo.commit("fix: one more");
    repo.push();
    const release = await nextStable(repo);
    expect(release?.version).toBe("1.0.0");
    expect(release?.notes).toContain("`during-rc`");
    expect(release?.notes).not.toContain("private-line");
    expect(release?.notes).not.toContain("there is no earlier release");
  }, 60_000);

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
