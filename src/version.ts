import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * What this build is (M74 T74.4, T74.5; D-005 §3, §7).
 *
 * A release image carries `QUARKINO_VERSION`, `QUARKINO_COMMIT` and
 * `QUARKINO_BUILD_DATE` in its environment: the `Dockerfile` bakes them from
 * the build args `scripts/release/image.ts` passes. Anything else (a
 * development checkout, `edge`, a test) is `0.0.0-development`, with the
 * checkout's commit when git can say it. It never fails: a version surface that
 * throws is worse than one that says it does not know.
 *
 * This is the only reader of those variables in `src/`; a test holds it to that.
 */

export const DEVELOPMENT_VERSION = "0.0.0-development";
const UNKNOWN = "unknown";

export interface BuildInfo {
  /** The release, or `0.0.0-development`. */
  version: string;
  /** The commit it was built from, or `unknown`. */
  commit: string;
  /** When the image was built; null outside an image. */
  buildDate: string | null;
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let checkoutCommit: string | null | undefined;

/** The checkout's HEAD, asked of git once per process; null when there is no git to ask. */
function gitCommit(): string | null {
  if (checkoutCommit === undefined) {
    const result = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    });
    const out = result.status === 0 ? result.stdout.trim() : "";
    checkoutCommit = /^[0-9a-f]{40}$/.test(out) ? out : null;
  }
  return checkoutCommit;
}

const baked = (value: string | undefined) =>
  value !== undefined && value !== "" && value !== UNKNOWN ? value : undefined;

/** The version a release, an install or a sync records: the build's, else the development marker. */
export function buildVersion(env: NodeJS.ProcessEnv = process.env): string {
  return baked(env.QUARKINO_VERSION) ?? DEVELOPMENT_VERSION;
}

/** The whole answer to "what is this running?". */
export function buildInfo(env: NodeJS.ProcessEnv = process.env): BuildInfo {
  return {
    version: buildVersion(env),
    commit: baked(env.QUARKINO_COMMIT) ?? gitCommit() ?? UNKNOWN,
    buildDate: baked(env.QUARKINO_BUILD_DATE) ?? null,
  };
}

/**
 * A release's version: `X.Y.Z`, or `X.Y.Z-rc.N` on the rc channel (D-005 §2),
 * and, for a project's build, the core release it carries with build
 * metadata: `2.0.0+trial.7` (M82 T82.6, D82.6).
 */
export interface ReleaseVersion {
  major: number;
  minor: number;
  patch: number;
  rc?: number;
  /**
   * SemVer build metadata (§10): a project's slug and build counter. Ignored
   * for precedence, so a project's build is ordered by the core it carries,
   * and the required stops and the downgrade rule hold for it as for the core.
   */
  build?: string;
}

/**
 * The shape `scripts/release/image.ts` tags, and build metadata in SemVer
 * §10's alphabet: dot-separated identifiers of `[0-9A-Za-z-]`. A test holds
 * the two parsers to the same answers. Anything else, `2.0.0+trial_7`
 * included, is no release: a development build, judged by its history.
 */
const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/**
 * The release `text` names, or null. `0.0.0-development` is not one: it has no
 * place in the release order (D-005 §7).
 */
export function parseRelease(text: string): ReleaseVersion | null {
  const match = RELEASE.exec(text);
  if (!match) return null;
  const version: ReleaseVersion = {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
  if (match[4] !== undefined) version.rc = Number(match[4]);
  if (match[5] !== undefined) version.build = match[5];
  return version;
}

export function formatRelease(version: ReleaseVersion): string {
  const core = `${version.major}.${version.minor}.${version.patch}`;
  const release = version.rc === undefined ? core : `${core}-rc.${version.rc}`;
  return version.build === undefined ? release : `${release}+${version.build}`;
}

/** The core release a version carries: itself, less any build metadata. */
export function corePart(version: ReleaseVersion): ReleaseVersion {
  const { build: _build, ...core } = version;
  return core;
}

/**
 * The core release a version carries, and a project's build metadata
 * (M82 T82.6): `2.0.0+trial.7` is `2.0.0` and `trial.7`, the core's `2.0.0`
 * is `2.0.0` and null, and a development build carries neither.
 */
export function releaseParts(version: string): { core: string | null; build: string | null } {
  const release = parseRelease(version);
  if (release === null) return { core: null, build: null };
  return { core: formatRelease(corePart(release)), build: release.build ?? null };
}

/**
 * SemVer precedence for releases: an rc before its release (§11), and build
 * metadata ignored (§10), so `2.0.0+trial.3` and `2.0.0+trial.7` are equal.
 */
export function compareReleases(a: ReleaseVersion, b: ReleaseVersion): number {
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    (a.rc === undefined ? (b.rc === undefined ? 0 : 1) : b.rc === undefined ? -1 : a.rc - b.rc)
  );
}
