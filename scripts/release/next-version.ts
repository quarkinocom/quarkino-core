import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import semanticRelease from "semantic-release";

/**
 * The GitHub release workflow's first job: what semantic-release would cut
 * from this commit, learnt from a dry run of `.releaserc.json` (no tag, no
 * release, no SBOM: `scripts/release/sbom.mjs` writes nothing in a dry run).
 *
 * It refuses to go on when there is nothing to release: a workflow run that
 * builds and tests an image for a version that will never exist proves
 * nothing, and the `publish` job would then fail after twenty minutes instead
 * of now. Its answer goes to `$GITHUB_OUTPUT` as `version`, `git_tag` and
 * `prerelease`, for every later job, and `publish` holds the real run to it.
 */

export interface NextRelease {
  version: string;
  gitTag: string;
  prerelease: boolean;
}

/** The outputs, as `$GITHUB_OUTPUT` lines. */
export function outputLines(next: NextRelease): string {
  return (
    `version=${next.version}\n` + `git_tag=${next.gitTag}\n` + `prerelease=${next.prerelease}\n`
  );
}

async function main(): Promise<void> {
  const result = await semanticRelease({ dryRun: true });
  if (!result) {
    console.error(
      "next-version: semantic-release would release nothing from this commit: no feat, fix or " +
        "breaking commit since the last release, or a branch it does not release from " +
        "(.releaserc.json). Nothing was built.",
    );
    process.exitCode = 1;
    return;
  }
  const next: NextRelease = {
    version: result.nextRelease.version,
    gitTag: result.nextRelease.gitTag,
    prerelease: result.nextRelease.version.includes("-"),
  };
  console.log(`next-version: ${next.gitTag}${next.prerelease ? " (a release candidate)" : ""}`);
  const output = process.env.GITHUB_OUTPUT;
  if (output) appendFileSync(output, outputLines(next));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`next-version: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
