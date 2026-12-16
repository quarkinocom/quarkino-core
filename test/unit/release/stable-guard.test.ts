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

  describe("as the job runs it", () => {
    const root = mkdtempSync(join(REPO, "test/tmp/stable-guard-"));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], {
        cwd: root,
      });
    const run = (env: Record<string, string>) => {
      try {
        execFileSync("npx", ["--no", "tsx", join(REPO, "scripts/release/stable-guard.ts")], {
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
  });
});
