import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stableGuard } from "../../../scripts/release/stable-guard.js";

/**
 * The release job's guard (M74 T74.2 AC8): no `1.0.0` by accident.
 */

const REPO = join(import.meta.dirname, "../../..");
const input = (over: Partial<Parameters<typeof stableGuard>[0]> = {}) => ({
  branch: "main",
  defaultBranch: "main",
  stableExists: false,
  env: {},
  ...over,
});

describe("the stable-release guard", () => {
  it("refuses on the default branch with no v1.0.0, naming the variable", () => {
    expect(stableGuard(input())).toMatch(/RELEASE_STABLE_ENABLED=true/);
  });

  it("lets the release run once v1.0.0 exists, or when the variable says so", () => {
    expect(stableGuard(input({ stableExists: true }))).toBeNull();
    expect(stableGuard(input({ env: { RELEASE_STABLE_ENABLED: "true" } }))).toBeNull();
    expect(stableGuard(input({ env: { RELEASE_STABLE_ENABLED: "yes" } }))).not.toBeNull();
  });

  it("never holds back next or a maintenance branch", () => {
    expect(stableGuard(input({ branch: "next" }))).toBeNull();
    expect(stableGuard(input({ branch: "1.1.x" }))).toBeNull();
  });

  describe("given the next version (the GitHub release workflow)", () => {
    it("always lets a release candidate through, on any branch", () => {
      expect(stableGuard(input({ nextVersion: "1.0.0-rc.1" }))).toBeNull();
      expect(stableGuard(input({ branch: "stable", nextVersion: "1.0.0-rc.7" }))).toBeNull();
    });

    it("holds back a first stable version on every branch, not only the default one", () => {
      expect(stableGuard(input({ nextVersion: "1.0.0" }))).toMatch(/RELEASE_STABLE_ENABLED=true/);
      expect(stableGuard(input({ branch: "stable", nextVersion: "1.0.0" }))).toMatch(
        /refusing to cut 1\.0\.0 from stable/,
      );
      expect(
        stableGuard(input({ branch: "stable", nextVersion: "1.0.0", stableExists: true })),
      ).toBeNull();
      expect(
        stableGuard(
          input({
            branch: "stable",
            nextVersion: "1.0.0",
            env: { RELEASE_STABLE_ENABLED: "true" },
          }),
        ),
      ).toBeNull();
    });
  });

  describe("as the job runs it", () => {
    const root = mkdtempSync(join(REPO, "test/tmp/stable-guard-"));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], {
        cwd: root,
      });
    const run = (env: Record<string, string>) => {
      try {
        const args = ["--no", "tsx", join(REPO, "scripts/release/stable-guard.ts")];
        if (env.NEXT) args.push(env.NEXT);
        execFileSync("npx", args, {
          cwd: root,
          env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...env },
          stdio: "pipe",
        });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };

    it("exits 1 before any release on main, and 0 once v1.0.0 is tagged", () => {
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "feat: first");
      const ci = { CI_COMMIT_BRANCH: "main", CI_DEFAULT_BRANCH: "main" };
      expect(run(ci)).toBe(1);
      git("tag", "v1.0.0");
      expect(run(ci)).toBe(0);
    }, 60_000);

    it("reads GitHub's branch and the version it is given", () => {
      const github = { GITHUB_REF_NAME: "main", DEFAULT_BRANCH: "main" };
      git("tag", "-d", "v1.0.0");
      expect(run(github)).toBe(1);
      expect(run({ ...github, NEXT: "1.0.0-rc.1" })).toBe(0);
      expect(run({ ...github, NEXT: "1.0.0" })).toBe(1);
    }, 60_000);
  });
});
