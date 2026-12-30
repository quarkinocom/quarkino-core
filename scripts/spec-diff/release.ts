import { execFileSync } from "node:child_process";

/**
 * `spec:diff --against-release <tag|latest>` (M75 T75.1): the document a
 * release promised, read from that release's git tag.
 *
 * The release attaches `docs/endpoints/openapi.json` as an asset, taken from
 * the tagged commit (`.releaserc.json`), so the tag holds the same bytes and
 * needs neither a network nor a credential. The clone has to hold the tags:
 * `fetch-depth: 0` in CI, `git fetch --tags` by hand.
 */

/** The name the release job gives the document among its assets. */
export const SPEC_ASSET = "openapi.json";

const VERSION = /^v(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?$/;

/**
 * The last release among `tags`: the highest final version, and before the
 * first final one the highest candidate. A candidate of the next version
 * promises nothing yet, so once there is a final release none is compared with.
 */
export function lastRelease(tags: readonly string[]): string | null {
  const versions = tags.flatMap((tag) => {
    const parts = VERSION.exec(tag);
    if (!parts) return [];
    const [, major, minor, patch, candidate] = parts;
    return [
      { tag, final: candidate === undefined, at: [major, minor, patch, candidate].map(Number) },
    ];
  });
  const finals = versions.filter(({ final }) => final);
  const among = finals.length > 0 ? finals : versions;
  among.sort((a, b) => {
    for (let i = 0; i < 4; i++) {
      const by = (a.at[i] || 0) - (b.at[i] || 0);
      if (by !== 0) return by;
    }
    return 0;
  });
  return among.at(-1)?.tag ?? null;
}

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * The release's document. `latest` is the last release this commit contains.
 *
 * 🔴 No tag is an error, never a pass: a clone without its tags looks the same
 * as a project that released nothing, and "nothing to compare" would read as
 * "nothing broke".
 */
export function releaseSpec(
  asked: string,
  path: string,
  cwd = process.cwd(),
): { tag: string; spec: unknown } {
  const tag =
    asked === "latest"
      ? lastRelease(git(cwd, ["tag", "--merged", "HEAD", "--list", "v*"]).split("\n"))
      : asked;
  if (tag === null) {
    throw new Error(
      "no release tag (vX.Y.Z) is in this clone's history: fetch the tags (`git fetch --tags`; " +
        "`fetch-depth: 0` in a workflow)",
    );
  }
  let raw: string;
  try {
    raw = git(cwd, ["show", `refs/tags/${tag}:${path}`]);
  } catch (error) {
    throw new Error(
      `could not read ${path} at the tag ${tag}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return { tag, spec: JSON.parse(raw) as unknown };
}
