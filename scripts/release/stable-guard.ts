import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * The release job's first step (M74 T74.2 AC8): on the default branch, refuse
 * before semantic-release runs unless `v1.0.0` exists or
 * `RELEASE_STABLE_ENABLED=true` is set.
 *
 * semantic-release's first stable release is `1.0.0`, immutable once cut, and
 * that is M75's to cut, on purpose. Until then one stray click on the manual
 * job would do it. `next` (`-rc.N`) and the maintenance branches are never
 * held back.
 */

export interface GuardInput {
  branch: string | undefined;
  defaultBranch: string | undefined;
  /** Whether the repository holds the `v1.0.0` tag. */
  stableExists: boolean;
  env: NodeJS.ProcessEnv;
}

/** The refusal, or `null` when the release may run. */
export function stableGuard(input: GuardInput): string | null {
  if (input.branch === undefined || input.branch !== (input.defaultBranch ?? "main")) return null;
  if (input.stableExists || input.env.RELEASE_STABLE_ENABLED === "true") return null;
  return (
    `release: refusing to release from ${input.branch}: there is no v1.0.0 yet, and the first ` +
    "stable release is cut on purpose (M75). Set RELEASE_STABLE_ENABLED=true on the job to cut it."
  );
}

function main(): void {
  const stableExists =
    execFileSync("git", ["tag", "--list", "v1.0.0"], { encoding: "utf8" }).trim() === "v1.0.0";
  const refusal = stableGuard({
    branch: process.env.CI_COMMIT_BRANCH,
    defaultBranch: process.env.CI_DEFAULT_BRANCH,
    stableExists,
    env: process.env,
  });
  if (refusal) {
    console.error(refusal);
    process.exitCode = 1;
    return;
  }
  console.log("release: the stable guard passes");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
