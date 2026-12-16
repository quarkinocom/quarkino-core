import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * The release an upgrade test starts from (M74 T74.10, D74.6).
 *
 * - The newest `v*` tag on an earlier commit, when an instance at it can
 *   upgrade to this commit: its image, `<repository>:X.Y.Z`, is the previous
 *   release. The repository is `$RELEASE_IMAGE_REPO` (GitHub Actions:
 *   `ghcr.io/<owner>/<name>`), or GitLab's `$CI_REGISTRY_IMAGE`.
 * - Otherwise, with `PREVIOUS_RELEASE_STAND_IN=false` (the GitHub release
 *   workflow), **none**: there is no earlier release, and the upgrade and
 *   rollback tests have nothing to start from. The public line's first
 *   release, `1.0.0-rc.1`, is such a release: no instance runs anything older.
 * - Otherwise a **stand-in**, built in the job from a commit: the oldest one
 *   an instance could upgrade from. It must carry the compose bundle
 *   (`deploy/compose/docker-compose.yml`, T74.9), which the jobs run as it is,
 *   and it must come after the last commit that removed a migration folder:
 *   before 1.0 a squash recreates the databases that hold the old history
 *   (D-004 rules 9, 10), so no upgrade crosses one. A tag from before that
 *   squash is not a previous release either.
 *
 * Every commit is found from the history, never pinned: a rebase or a squash
 * moves them, and the rule still names the right one.
 *
 * Runs in `docker:28-cli` with Alpine's Node, so it imports nothing but
 * Node's own modules, as `scripts/release/image.ts` does.
 */

export const BUNDLE = "deploy/compose/docker-compose.yml";
export const MIGRATIONS = "prisma/migrations";
const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/;

export type PreviousRelease =
  | { kind: "release"; tag: string; commit: string; image: string }
  | { kind: "stand-in"; commit: string; why: string }
  | { kind: "none"; why: string };

export interface PreviousOptions {
  /**
   * Whether a commit stands in when there is no release to start from (D74.6,
   * the GitLab pipeline's answer before its first release). When false, the
   * answer is `none`.
   */
  standIn?: boolean;
}

export type Git = (args: readonly string[]) => string;

export const git =
  (cwd: string): Git =>
  (args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function release(tag: string): [number, number, number, number] | null {
  const m = RELEASE_TAG.exec(tag);
  if (!m) return null;
  // A final release sorts after every candidate of its number.
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

/** The newest release among `tags`, by version, or null. */
export function newestRelease(tags: readonly string[]): string | null {
  let best: { tag: string; key: number[] } | null = null;
  for (const tag of tags) {
    const key = release(tag);
    if (key && (!best || compare(key, best.key) > 0)) best = { tag, key };
  }
  return best?.tag ?? null;
}

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

export function previousRelease(
  run: Git,
  registryImage: string | undefined,
  { standIn = true }: PreviousOptions = {},
): PreviousRelease {
  const isAncestor = (older: string, newer: string) => {
    try {
      run(["merge-base", "--is-ancestor", older, newer]);
      return true;
    } catch {
      return false;
    }
  };
  // The last squash: a commit that removed a migration folder's file.
  const squash =
    lines(
      run([
        "log",
        "--no-renames",
        "--diff-filter=D",
        "-1",
        "--format=%H",
        "HEAD",
        "--",
        MIGRATIONS,
      ]),
    )[0] ?? null;

  // Not the tag on this very commit: a release tag's own pipeline tests the
  // release it is cutting, whose image does not exist until that pipeline has
  // pushed it, and an upgrade from a commit to itself proves nothing.
  const here = new Set(lines(run(["tag", "--points-at", "HEAD", "--list", "v*"])));
  const tag = newestRelease(
    lines(run(["tag", "--merged", "HEAD", "--list", "v*"])).filter((name) => !here.has(name)),
  );
  if (tag) {
    const commit = run(["rev-list", "-n", "1", tag]);
    if (!squash || isAncestor(squash, commit)) {
      if (!registryImage)
        throw new Error(
          `${tag} is the previous release, and neither RELEASE_IMAGE_REPO nor CI_REGISTRY_IMAGE is set`,
        );
      return { kind: "release", tag, commit, image: `${registryImage}:${tag.slice(1)}` };
    }
  }

  if (!standIn) {
    return {
      kind: "none",
      why: tag
        ? `${tag} is from before the last squash, which no upgrade crosses, and no commit stands in`
        : "there is no v* tag yet: this is the first release, and nothing upgrades to it",
    };
  }

  const bundle = lines(
    run([
      "log",
      "--no-renames",
      "--diff-filter=A",
      "--reverse",
      "--format=%H",
      "HEAD",
      "--",
      BUNDLE,
    ]),
  )[0];
  if (!bundle)
    throw new Error(`no commit before HEAD carries ${BUNDLE}: there is nothing to upgrade from`);
  const afterSquash = squash !== null && isAncestor(bundle, squash) && squash !== bundle;
  const commit = afterSquash ? squash : bundle;
  const why = [
    tag
      ? `${tag} is from before the last squash, which no upgrade crosses`
      : "there is no v* tag yet",
    afterSquash
      ? "this is the last commit that removed migrations (a squash), and it carries the compose bundle"
      : "this is the first commit that carries the compose bundle",
  ].join("; ");
  return { kind: "stand-in", commit, why };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const previous = previousRelease(
    git(process.cwd()),
    process.env.RELEASE_IMAGE_REPO || process.env.CI_REGISTRY_IMAGE,
    { standIn: process.env.PREVIOUS_RELEASE_STAND_IN !== "false" },
  );
  console.log(JSON.stringify(previous));
}
