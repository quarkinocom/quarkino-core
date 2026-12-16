// The release job's SBOM step (#1224), as `.releaserc.json` names it.
//
// semantic-release calls `prepare` once the next version is known and before
// it creates the tag, so the document carries the version being released, and
// a generator that fails, or a document that is not the shipped tree, stops
// the release before there is a tag to leave behind. The GitLab plugin then
// attaches `sbom.cdx.json` with the other assets.
//
// A dry run writes nothing: semantic-release runs `prepare` in one too, and
// the configuration's own test runs it over fixture repositories.
import { spawnSync } from "node:child_process";

export function prepare(_config, context) {
  const { nextRelease, logger, cwd, options } = context;
  if (options?.dryRun) {
    logger.log("sbom: dry run, no SBOM written");
    return;
  }
  const run = spawnSync(
    "npm",
    ["run", "--silent", "sbom", "--", "--version", nextRelease.version],
    {
      cwd,
      stdio: "inherit",
    },
  );
  if (run.status !== 0) {
    throw new Error(
      "npm run sbom failed: a release attaches no SBOM it could not hold to the lockfile",
    );
  }
}
