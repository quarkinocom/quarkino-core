import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLE, git, newestRelease, previousRelease } from "../../scripts/ci/previous-release.js";
import { compareVersions, parseVersion } from "../../scripts/release/image.js";

/**
 * Which release an upgrade test starts from (M74 T74.10, D74.6), over a
 * throwaway repository whose history is built commit by commit: no tag yet, a
 * candidate, a squash after it, a release after the squash.
 */

const REGISTRY = "registry.example/quarkino-core";

describe("newestRelease", () => {
  it("orders by version, a final after its candidates, and ignores what is not a release tag", () => {
    expect(
      newestRelease(["v0.9.9", "v1.0.0-rc.2", "v1.0.0-rc.10", "v1.0.0-rc.1", "v1.0", "latest"]),
    ).toBe("v1.0.0-rc.10");
    expect(newestRelease(["v1.0.0-rc.3", "v1.0.0", "v0.10.0"])).toBe("v1.0.0");
    expect(newestRelease(["v2.0.0", "v10.0.0", "v9.9.9"])).toBe("v10.0.0");
    expect(newestRelease([])).toBeNull();
  });

  it("agrees with the release job's order", () => {
    const tags = ["v1.0.0-rc.1", "v1.0.0-rc.2", "v1.0.0", "v1.1.0-rc.1", "v1.0.1", "v2.0.0-rc.1"];
    const byImage = [...tags].sort((a, b) =>
      compareVersions(parseVersion(a.slice(1))!, parseVersion(b.slice(1))!),
    );
    expect(newestRelease(tags)).toBe(byImage.at(-1));
    for (let i = 1; i <= tags.length; i += 1) {
      expect(newestRelease(byImage.slice(0, i))).toBe(byImage[i - 1]);
    }
  });
});

describe("previousRelease", () => {
  let repo: string;
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(join(repo, dirname(path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const commit = (message: string) => {
    run("add", "-A");
    run("commit", "-q", "-m", message);
    return run("rev-parse", "HEAD");
  };
  const previous = () => previousRelease(git(repo), REGISTRY);

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "previous-release-"));
    run("init", "-q", "-b", "main");
    run("config", "user.email", "ci@example.test");
    run("config", "user.name", "CI");
    write("prisma/migrations/0001_first/migration.sql", "CREATE TABLE a (id int);\n");
    commit("the first migration");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("is never the tag on this very commit: a release's own pipeline starts from the one before", () => {
    // v1.0.0-rc.1's pipeline named rc.1 as the previous release and tried to
    // pull an image that same pipeline had not pushed yet (pipeline 8184).
    write(BUNDLE, "services: {}\n");
    const bundle = commit("the bundle");
    run("tag", "v1.0.0-rc.1");
    expect(previous()).toMatchObject({ kind: "stand-in", commit: bundle });

    write("src/a.ts", "export {};\n");
    commit("a fix");
    run("tag", "v1.0.0-rc.2");
    expect(previous()).toEqual({
      kind: "release",
      tag: "v1.0.0-rc.1",
      commit: bundle,
      image: `${REGISTRY}:1.0.0-rc.1`,
    });
  });

  it("refuses a history with no bundle: there is nothing to upgrade from", () => {
    expect(() => previous()).toThrow(`no commit before HEAD carries ${BUNDLE}`);
  });

  it("before any tag: the first commit that carries the bundle, whatever came after it", () => {
    write(BUNDLE, "services: {}\n");
    const bundle = commit("the bundle");
    write("prisma/migrations/0002_second/migration.sql", "CREATE TABLE b (id int);\n");
    write(BUNDLE, "services: { api: {} }\n");
    commit("a migration, and the bundle changed");
    expect(previous()).toEqual({
      kind: "stand-in",
      commit: bundle,
      why: "there is no v* tag yet; this is the first commit that carries the compose bundle",
    });
  });

  it("a bundle taken out and put back: still the first commit that carried it", () => {
    // The job runs this commit's bundle with the stand-in's image, so what
    // counts is the oldest image that has what the bundle runs.
    write(BUNDLE, "services: {}\n");
    const first = commit("the bundle");
    rmSync(join(repo, BUNDLE));
    commit("the bundle taken out");
    write(BUNDLE, "services: { api: {} }\n");
    commit("the bundle put back");
    expect(previous()).toMatchObject({ kind: "stand-in", commit: first });
  });

  it("with a release tag: that release's image", () => {
    write(BUNDLE, "services: {}\n");
    const tagged = commit("the bundle");
    run("tag", "v1.0.0-rc.1");
    write("prisma/migrations/0002_second/migration.sql", "CREATE TABLE b (id int);\n");
    commit("after the release");
    expect(previous()).toEqual({
      kind: "release",
      tag: "v1.0.0-rc.1",
      commit: tagged,
      image: `${REGISTRY}:1.0.0-rc.1`,
    });
  });

  it("after a squash: the squash commit, not a release from before it", () => {
    write(BUNDLE, "services: {}\n");
    commit("the bundle");
    run("tag", "v1.0.0-rc.1");
    rmSync(join(repo, "prisma/migrations/0001_first"), { recursive: true });
    write("prisma/migrations/0002_baseline/migration.sql", "CREATE TABLE a (id int);\n");
    const squash = commit("the squash");
    write("README.md", "after the squash\n");
    commit("a commit after it");
    expect(previous()).toEqual({
      kind: "stand-in",
      commit: squash,
      why:
        "v1.0.0-rc.1 is from before the last squash, which no upgrade crosses; this is the last " +
        "commit that removed migrations (a squash), and it carries the compose bundle",
    });

    // A release cut after the squash is the previous release again, for the
    // commits that follow it.
    run("tag", "v1.0.0");
    write("README.md", "after the release\n");
    commit("a commit after the release");
    expect(previous()).toMatchObject({ kind: "release", tag: "v1.0.0" });
  });

  it("a squash before the bundle: the bundle's commit", () => {
    rmSync(join(repo, "prisma/migrations/0001_first"), { recursive: true });
    write("prisma/migrations/0002_baseline/migration.sql", "CREATE TABLE a (id int);\n");
    commit("the squash");
    write(BUNDLE, "services: {}\n");
    const bundle = commit("the bundle");
    expect(previous()).toMatchObject({ kind: "stand-in", commit: bundle });
  });

  it("without a stand-in (the GitHub release workflow): none before the first release, never a commit", () => {
    write(BUNDLE, "services: {}\n");
    commit("the bundle");
    const none = () => previousRelease(git(repo), REGISTRY, { standIn: false });
    expect(none()).toEqual({
      kind: "none",
      why: "there is no v* tag yet: this is the first release, and nothing upgrades to it",
    });
    // The tag on this very commit is the release being cut: still none.
    run("tag", "v1.0.0-rc.1");
    expect(none()).toMatchObject({ kind: "none" });
    write("README.md", "after the first release\n");
    const after = commit("after the first release");
    expect(after).not.toBe("");
    expect(none()).toEqual({
      kind: "release",
      tag: "v1.0.0-rc.1",
      commit: run("rev-list", "-n", "1", "v1.0.0-rc.1"),
      image: `${REGISTRY}:1.0.0-rc.1`,
    });
  });

  it("reads only tags this commit carries", () => {
    write(BUNDLE, "services: {}\n");
    const bundle = commit("the bundle");
    run("checkout", "-q", "-b", "elsewhere");
    write("other.txt", "x\n");
    commit("elsewhere");
    run("tag", "v9.0.0");
    run("checkout", "-q", "main");
    expect(previous()).toMatchObject({ kind: "stand-in", commit: bundle });
  });
});
