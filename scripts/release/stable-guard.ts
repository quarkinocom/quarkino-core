import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * The release's first step (M74 T74.2 AC8): no first stable release by
 * accident. semantic-release's first stable release is `1.0.0`, immutable
 * once cut, and it is cut on purpose: unless a stable `v1.0.0` exists or
 * `RELEASE_STABLE_ENABLED=true` is set, the guard refuses.
 *
 * Two ways to run it:
 *
 * - **With the next version** (`stable-guard.ts <version>`, the GitHub release
 *   workflow, after semantic-release's dry run). A release candidate
 *   (`X.Y.Z-rc.N`) always passes: `main` releases candidates. A stable
 *   version is held back until the first stable release exists, whatever
 *   the branch, so that neither the `stable` branch nor a `main` turned into
 *   a release branch cuts `1.0.0` by one stray click.
 * - **Without it** (GitLab's `release` job, kept for reference): the branch
 *   decides, as before. The default branch is held back, `next` and the
 *   maintenance branches are not.
 *
 * The branch is `CI_COMMIT_BRANCH` or GitHub's `GITHUB_REF_NAME`; the default
 * branch `CI_DEFAULT_BRANCH` or `DEFAULT_BRANCH` (the workflow passes
 * `github.event.repository.default_branch`, which GitHub sets in no variable).
 */

export interface GuardInput {
  branch: string | undefined;
  defaultBranch: string | undefined;
  /** Whether the repository holds the `v1.0.0` tag. */
  stableExists: boolean;
  env: NodeJS.ProcessEnv;
  /** The version semantic-release's dry run would cut, when known. */
  nextVersion?: string;
}

const RC = /^\d+\.\d+\.\d+-rc\.\d+$/;

/** The refusal, or `null` when the release may run. */
export function stableGuard(input: GuardInput): string | null {
  if (input.nextVersion !== undefined) {
    if (RC.test(input.nextVersion)) return null;
  } else if (input.branch === undefined || input.branch !== (input.defaultBranch ?? "main")) {
    return null;
  }
  if (input.stableExists || input.env.RELEASE_STABLE_ENABLED === "true") return null;
  const what =
    input.nextVersion === undefined
      ? `to release from ${input.branch}`
      : `to cut ${input.nextVersion} from ${input.branch ?? "this branch"}`;
  return (
    `release: refusing ${what}: there is no v1.0.0 yet, and the first stable release is cut ` +
    "on purpose. Set RELEASE_STABLE_ENABLED=true to cut it."
  );
}

function main(): void {
  const stableExists =
    execFileSync("git", ["tag", "--list", "v1.0.0"], { encoding: "utf8" }).trim() === "v1.0.0";
  const nextVersion = process.argv[2];
  const refusal = stableGuard({
    branch: process.env.CI_COMMIT_BRANCH ?? process.env.GITHUB_REF_NAME,
    defaultBranch: process.env.CI_DEFAULT_BRANCH ?? process.env.DEFAULT_BRANCH,
    stableExists,
    env: process.env,
    ...(nextVersion ? { nextVersion } : {}),
  });
  if (refusal) {
    console.error(refusal);
    process.exitCode = 1;
    return;
  }
  console.log("release: the stable guard passes");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
