import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  compareReleases,
  formatRelease,
  parseRelease,
  type ReleaseVersion,
} from "../../version.js";

/**
 * Which upgrades a build allows (D-005 §4, §6, §7; M74 T74.7).
 *
 * `release-policy.json`, at the package root and baked into the image, is the
 * TARGET's: the build being deployed knows what it requires.
 *
 * - `minUpgradeFrom`: the oldest installed release it upgrades from at all.
 * - `requiredStops`: minor lines, `"X.Y"`. An upgrade from `a` to `b` crossing
 *   a line `S` that `a` has not reached (`a < S.0`, `b` beyond `S`) is refused,
 *   naming `S`: an instance upgrades to the newest `S` first.
 * - A downgrade is refused: there are no down migrations (§6).
 * - A development build, installed or targeted, has no place in the release
 *   order. The migration history decides instead: allowed when the database
 *   holds no migration this build lacks (§7).
 * - A project's build (`2.0.0+trial.7`, M82 T82.6, D82.6) is ordered by the
 *   core release it carries: build metadata is ignored for precedence (SemVer
 *   §10), so the stops and the downgrade rule hold for a project as for the
 *   core, and two builds of one core release are equal, the newer one's
 *   project migrations applied as pending ones are.
 */

export const RELEASE_POLICY_FILE = fileURLToPath(
  new URL("../../../release-policy.json", import.meta.url),
);

export interface ReleasePolicy {
  minUpgradeFrom: string;
  requiredStops: string[];
}

const STOP = /^(\d+)\.(\d+)$/;

/** The policy in `file`; a file that is not one is refused, naming what is wrong. */
export function readReleasePolicy(file: string = RELEASE_POLICY_FILE): ReleasePolicy {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} cannot be read: ${(error as Error).message}`, { cause: error });
  }
  const policy = parsed as Partial<ReleasePolicy> | null;
  const problems: string[] = [];
  if (typeof policy?.minUpgradeFrom !== "string" || !parseRelease(policy.minUpgradeFrom)) {
    problems.push('"minUpgradeFrom" must be a release, X.Y.Z or X.Y.Z-rc.N');
  }
  const stops = policy?.requiredStops;
  if (!Array.isArray(stops) || stops.some((stop) => typeof stop !== "string" || !STOP.test(stop))) {
    problems.push('"requiredStops" must be a list of minor lines, "X.Y"');
  }
  if (problems.length > 0)
    throw new Error(`${file} is not a release policy: ${problems.join("; ")}`);
  return { minUpgradeFrom: policy!.minUpgradeFrom!, requiredStops: [...stops!] };
}

export type UpgradeVerdict =
  | { allowed: true; rule: "release" | "development"; message: string }
  | { allowed: false; rule: "release" | "development"; message: string; fix: string };

export interface UpgradeQuestion {
  /** The version the instance recorded, or null when it recorded none. */
  installed: string | null;
  /** This build's. */
  target: string;
  policy: ReleasePolicy;
  /** Migrations the database applied that this build does not ship. */
  unknown: readonly string[];
}

const lineOf = (stop: string): ReleaseVersion => {
  const [, major, minor] = STOP.exec(stop)!;
  return { major: Number(major), minor: Number(minor), patch: 0 };
};

/** Whether `installed` may become `target`, and the rule that said so. */
export function judgeUpgrade({
  installed,
  target,
  policy,
  unknown,
}: UpgradeQuestion): UpgradeVerdict {
  const from = installed === null ? null : parseRelease(installed);
  const to = parseRelease(target);
  if (!from || !to) {
    const who = !from
      ? `installed version ${installed ?? "(none recorded)"}: a development install`
      : `this build, ${target}: a development build`;
    if (unknown.length === 0) {
      return {
        allowed: true,
        rule: "development",
        message: `${who}, checked by its migration history: every migration the database has applied is in this build`,
      };
    }
    return {
      allowed: false,
      rule: "development",
      message: `${who}, checked by its migration history: the database has applied ${unknown.length} this build does not have`,
      fix:
        "deploy the build that applied them. Before 1.0, a database from before a squash is " +
        "recreated (D-004 rule 10)",
    };
  }
  const was = formatRelease(from);
  const now = formatRelease(to);
  if (compareReleases(to, from) < 0) {
    return {
      allowed: false,
      rule: "release",
      message: `this build is ${now}, older than the installed ${was}: a downgrade is refused`,
      fix:
        `deploy ${was} or newer. To go back, restore the backup taken before the upgrade, or ` +
        "start this build's API and worker without upgrading, which run on the newer schema in " +
        "rollback mode (D-005 §6)",
    };
  }
  const oldest = parseRelease(policy.minUpgradeFrom)!;
  if (compareReleases(from, oldest) < 0) {
    return {
      allowed: false,
      rule: "release",
      message: `${now} upgrades from ${formatRelease(oldest)} or newer, and this instance is at ${was}`,
      fix: `upgrade to a release that upgrades from ${was} first, then to ${now}`,
    };
  }
  const crossed = policy.requiredStops
    .map(lineOf)
    .sort(compareReleases)
    .find(
      (line) =>
        compareReleases(from, line) < 0 &&
        (to.major > line.major || (to.major === line.major && to.minor > line.minor)),
    );
  if (crossed) {
    const stop = `${crossed.major}.${crossed.minor}`;
    return {
      allowed: false,
      rule: "release",
      message: `${was} to ${now} crosses the required stop ${stop}`,
      fix: `upgrade to the newest ${stop} release first, then to ${now}`,
    };
  }
  return {
    allowed: true,
    rule: "release",
    message:
      compareReleases(to, from) !== 0
        ? `installed ${was}, and this build, ${now}, upgrades from it`
        : was === now
          ? `installed ${was}, and this build is the same release`
          : // Two builds of one core release (M82 T82.6): equal by SemVer §10,
            // and the project's own migrations are what the upgrade applies.
            `installed ${was}, and this build, ${now}, carries the same core release`,
  };
}
