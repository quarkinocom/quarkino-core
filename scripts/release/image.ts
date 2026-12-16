import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * The runtime image: which tags a build pushes, and which image a deploy pins
 * (M74 T74.4, D-005 §3).
 *
 * | Tag                   | Pushed by                                          |
 * | --------------------- | -------------------------------------------------- |
 * | `X.Y.Z`, `X.Y.Z-rc.N` | its tag pipeline, once: never overwritten           |
 * | `X.Y`, `X`, `latest`  | a stable release that is the newest of that line   |
 * | `edge`, `cache`       | every build of the default branch                  |
 *
 * GitLab Free/CE has no protected container tags, so the check before
 * pushing `X.Y.Z` is the only thing that keeps it immutable: an `X.Y.Z` built
 * from this commit is not pushed again (a re-run after a half push still moves
 * the rolling tags), and one built from another commit fails the job. The
 * GitLab release records the digest, so a deploy can refuse a tag that no
 * longer matches it.
 *
 * `publish` runs in the build job; `deploy-target` prints the digest a stage
 * deploy pins. It runs in `docker:28-cli` with Alpine's Node, which strips the
 * types itself, so this file imports nothing but Node's own modules.
 */

export const DEVELOPMENT = "0.0.0-development";
/**
 * The tags the project's registry cleanup policy keeps for good
 * (`name_regex_keep`, set through the API on 2026-09-29; D-005 §8). Every
 * other tag is removed after 14 days. Every tag this file pushes matches it:
 * `test/unit/release/image.test.ts` holds the two together.
 */
export const KEEP_TAGS = /^(latest|edge|cache|v?\d+\.\d+\.\d+(-rc\.\d+)?|\d+\.\d+|\d+)$/;
const REVISION = "org.opencontainers.image.revision";
const VERSION_LABEL = "org.opencontainers.image.version";
const DIGEST = /^sha256:[0-9a-f]{64}$/;
/** The release job creates the GitLab release just after it pushes the tag. */
const RELEASE_WAIT = { attempts: 20, ms: 15_000 };

export interface Version {
  major: number;
  minor: number;
  patch: number;
  rc?: number;
  /** SemVer build metadata: a project's build of a core release (M82 T82.6). */
  build?: string;
}

/** `src/version.ts`'s `RELEASE`, twin: a test holds the two to the same answers. */
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text);
  if (!match) return null;
  const version: Version = {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
  if (match[4] !== undefined) version.rc = Number(match[4]);
  if (match[5] !== undefined) version.build = match[5];
  return version;
}

export function formatVersion(version: Version): string {
  const core = `${version.major}.${version.minor}.${version.patch}`;
  const release = version.rc === undefined ? core : `${core}-rc.${version.rc}`;
  return version.build === undefined ? release : `${release}+${version.build}`;
}

/** SemVer order for these versions: an rc sorts before its release. */
export function compareVersions(a: Version, b: Version): number {
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    (a.rc === undefined ? (b.rc === undefined ? 0 : 1) : b.rc === undefined ? -1 : a.rc - b.rc)
  );
}

/**
 * The tags a release pushes: its own, then each rolling tag it is the newest
 * stable release for. A rolling tag only moves forward, so a backport `1.1.5`
 * released after `1.3.0` moves `1.1` and neither `1` nor `latest`. An rc
 * pushes only its own tag.
 */
export function releaseTags(version: Version, released: readonly Version[]): string[] {
  const tags = [formatVersion(version)];
  if (version.rc !== undefined) return tags;
  const stable = released.filter((other) => other.rc === undefined);
  const newestOf = (line: (other: Version) => boolean) =>
    stable.filter(line).every((other) => compareVersions(version, other) >= 0);
  if (newestOf((o) => o.major === version.major && o.minor === version.minor)) {
    tags.push(`${version.major}.${version.minor}`);
  }
  if (newestOf((o) => o.major === version.major)) tags.push(`${version.major}`);
  if (newestOf(() => true)) tags.push("latest");
  return tags;
}

/**
 * `releaseTags` from tag names, as the GitHub release workflow asks for them
 * (`image.ts release-tags <version>`): `version` and the `v*` git tags, every
 * other tag left out. The release's own tag may already be among them: it is
 * created just before the image is pushed.
 */
export function releaseTagsFor(version: string, gitTags: readonly string[]): string[] {
  const parsed = parseVersion(version);
  if (!parsed || parsed.build !== undefined || version.startsWith("v")) {
    throw new Error(`${version} is not a release version (X.Y.Z or X.Y.Z-rc.N)`);
  }
  const released = gitTags
    .map((tag) => (/^v\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(tag) ? parseVersion(tag) : null))
    .filter((other): other is Version => other !== null);
  return releaseTags(parsed, released);
}

export type Plan =
  | { kind: "edge"; version: string }
  | { kind: "release"; version: string; gitTag: string; rolling: string[] };

/** What this pipeline builds: `edge` on the default branch, a release on a `v` tag. */
export function planImage(
  ref: { tag?: string; branch?: string; defaultBranch?: string },
  released: readonly Version[],
): Plan {
  if (ref.tag) {
    const version = ref.tag.startsWith("v") ? parseVersion(ref.tag) : null;
    // Build metadata is a project's build of a release, never the core's tag.
    if (!version || version.build !== undefined) {
      throw new Error(`${ref.tag} is not a release tag (vX.Y.Z or vX.Y.Z-rc.N)`);
    }
    const [exact, ...rolling] = releaseTags(version, released);
    return { kind: "release", version: exact!, gitTag: ref.tag, rolling };
  }
  if (ref.branch !== undefined && ref.branch === ref.defaultBranch) {
    return { kind: "edge", version: DEVELOPMENT };
  }
  throw new Error(
    `an image is built for the default branch or a release tag, not ${ref.branch ?? "this pipeline"}`,
  );
}

/**
 * What a project built as a fork says of itself, from `projects/project.json`
 * (M82 T82.2): the slug its builds carry, and the core release it is built on.
 * Read here with `JSON.parse` and nothing else: this file runs in the Docker
 * CLI's Alpine Node and imports only Node's own modules.
 */
export interface ProjectRef {
  name: string;
  /** A release tag, `v2.0.0` or `v2.0.0-rc.1`, or the commit a fork was cut from. */
  core: string;
}

export type ProjectPlan =
  | {
      kind: "project";
      /** `QUARKINO_VERSION`: the core release, and the project's build as metadata. */
      version: string;
      /** The exact tag first, never overwritten; then the rolling one, on the default branch. */
      tags: string[];
      /** The project tag this pipeline is for, recorded in a label. */
      gitTag?: string;
    }
  | { kind: "none"; reason: string };

const NAME = /^[a-z](?:[a-z0-9-]{0,18}[a-z0-9])?$/;

/**
 * What a project's pipeline builds (M82 T82.6, D82.6): on its default
 * branch, and on a tag `<name>-v…`, the core release it carries with its own
 * build counter as SemVer build metadata (`2.0.0+trial.7`, §10), tagged
 * `2.0.0_trial.7` because an image tag may not hold `+` (Helm writes `_` for
 * it in OCI registries for the same reason, 3.8.0's release notes), and
 * `trial-edge` on the default branch. A core tag builds nothing in a fork: the
 * fork carries every core tag, and the core's image is the core's to publish.
 * A fork cut from a commit, before its release is tagged, builds
 * `0.0.0-development` under `<name>-edge` alone: it has no release to carry.
 */
export function planProjectImage(
  project: ProjectRef,
  ref: { tag?: string; branch?: string; defaultBranch?: string },
  counter: string,
): ProjectPlan {
  if (!NAME.test(project.name)) {
    throw new Error(`projects/project.json "name" is not a slug: ${JSON.stringify(project.name)}`);
  }
  if (ref.tag !== undefined && /^v\d/.test(ref.tag)) {
    return {
      kind: "none",
      reason:
        `${ref.tag} is a core tag. A fork carries the core's tags, and the core's image is the ` +
        "core's to publish: nothing is built.",
    };
  }
  const projectTag = ref.tag !== undefined && ref.tag.startsWith(`${project.name}-v`);
  if (ref.tag !== undefined && !projectTag) {
    throw new Error(
      `${ref.tag} is neither a core tag nor a tag of ${project.name} (${project.name}-v…)`,
    );
  }
  if (!projectTag && (ref.branch === undefined || ref.branch !== ref.defaultBranch)) {
    throw new Error(
      `a project's image is built for its default branch or a ${project.name}-v… tag, not ` +
        `${ref.branch ?? "this pipeline"}`,
    );
  }
  if (!/^\d+$/.test(counter)) {
    throw new Error(
      `the build counter must be a number (CI_PIPELINE_IID), not ${JSON.stringify(counter)}`,
    );
  }
  const core = project.core.startsWith("v") ? parseVersion(project.core) : null;
  const rolling = projectTag ? [] : [`${project.name}-edge`];
  const gitTag = projectTag ? { gitTag: ref.tag! } : {};
  if (core === null || core.build !== undefined) {
    return { kind: "project", version: DEVELOPMENT, tags: rolling, ...gitTag };
  }
  const release = formatVersion(core);
  return {
    kind: "project",
    version: `${release}+${project.name}.${counter}`,
    tags: [`${release}_${project.name}.${counter}`, ...rolling],
    ...gitTag,
  };
}

/**
 * The tags a fork's registry cleanup policy keeps (`name_regex_keep`), printed
 * by the build for the project to set once: every exact build, the rolling
 * tag and the cache. The core's own `KEEP_TAGS` is not changed by a project.
 */
export function projectKeepTags(name: string): string {
  return `^(cache|${name}-edge|\\d+\\.\\d+\\.\\d+(-rc\\.\\d+)?_${name}\\.\\d+)$`;
}

export interface RemoteImage {
  digest: string;
  labels: Record<string, string>;
}

export type PushDecision =
  { action: "push" } | { action: "skip" } | { action: "refuse"; reason: string };

/** Push `tag`, skip it (built from this commit already), or refuse to overwrite it. */
export function pushDecision(
  tag: string,
  existing: RemoteImage | null,
  commit: string,
): PushDecision {
  if (existing === null) return { action: "push" };
  const revision = existing.labels[REVISION];
  if (revision === commit) return { action: "skip" };
  return {
    action: "refuse",
    reason:
      `${tag} exists (${existing.digest}), built from ${revision ?? "an unrecorded commit"}, ` +
      `and this pipeline is ${commit}. A release image is never overwritten (D-005 §3): ` +
      "cut a new version instead.",
  };
}

/** `https://<registry>/v2/<path>/manifests/<digest>`: the release's record of its image. */
export function manifestUrl(image: string, digest: string): string {
  const slash = image.indexOf("/");
  return `https://${image.slice(0, slash)}/v2/${image.slice(slash + 1)}/manifests/${digest}`;
}

export function digestOfUrl(url: string): string | null {
  return /\/manifests\/(sha256:[0-9a-f]{64})$/.exec(url)?.[1] ?? null;
}

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface Io {
  /** `capture` false streams the output into the job log (a build, a push). */
  run(command: string, args: readonly string[], capture: boolean): RunResult;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  writeFile(path: string, content: string): void;
}

export interface ImageEnv {
  /** The repository the image goes to: `$CI_REGISTRY_IMAGE`. */
  image: string;
  commit: string;
  tag?: string;
  branch?: string;
  defaultBranch?: string;
  buildDate: string;
  source?: string;
  /** `$CI_API_V4_URL`, `$CI_PROJECT_ID`, and `GITLAB_TOKEN` when set. */
  api?: { url: string; project: string; token?: string };
  repositoryUrl?: string;
  /** Released versions given outright (a rehearsal); otherwise read from the `v*` git tags. */
  released?: Version[];
  dockerfile: string;
  context: string;
  dotenv: string;
  /** Record the digest on the GitLab release. Off only for a rehearsal against a scratch repository. */
  record: boolean;
  /** A fork's `projects/project.json`, when there is one: the project plan replaces the core's. */
  project?: ProjectRef;
  /** The project's build counter: `$CI_PIPELINE_IID`. */
  counter?: string;
}

function check(io: Io, command: string, args: readonly string[], capture = false): string {
  const result = io.run(command, args, capture);
  if (result.status !== 0) {
    const detail = result.stderr.trim();
    throw new Error(
      `${command} ${args.slice(0, 3).join(" ")} failed (exit ${result.status})${detail ? `: ${detail}` : ""}`,
    );
  }
  return result.stdout;
}

/** The image a tag names in the registry, or null when there is none. */
export function inspectImage(io: Io, ref: string): RemoteImage | null {
  const result = io.run(
    "docker",
    ["buildx", "imagetools", "inspect", ref, "--format", "{{json .}}"],
    true,
  );
  if (result.status !== 0) {
    if (/: not found\s*$/.test(result.stderr.trim())) return null;
    throw new Error(`cannot read ${ref} from the registry: ${result.stderr.trim()}`);
  }
  const parsed = JSON.parse(result.stdout) as {
    manifest?: { digest?: string };
    image?: { config?: { Labels?: Record<string, string> | null } };
  };
  const digest = parsed.manifest?.digest;
  if (!digest || !DIGEST.test(digest)) throw new Error(`${ref}: the registry gave no digest`);
  return { digest, labels: parsed.image?.config?.Labels ?? {} };
}

/**
 * Point `tag` at the image `digest` names, in the registry, without pulling it.
 *
 * `--prefer-index=false`: left to itself `imagetools create` wraps a single
 * manifest in an image index, and the tag then names the index. The image
 * pulled is the same and the digest is not: 1.0.0's rolling tags answered
 * another digest than `1.0.0` did, while this function logged the one it had
 * asked for. So the tag is read back, and a digest that is not the release's
 * fails the job.
 */
function retag(io: Io, image: string, tag: string, digest: string): void {
  check(io, "docker", [
    "buildx",
    "imagetools",
    "create",
    "--prefer-index=false",
    "--tag",
    `${image}:${tag}`,
    `${image}@${digest}`,
  ]);
  const moved = inspectImage(io, `${image}:${tag}`)?.digest;
  if (moved !== digest) {
    throw new Error(`${image}:${tag} names ${moved ?? "nothing"} after the move, not ${digest}`);
  }
  io.log(`${image}:${tag} -> ${digest}`);
}

async function request(
  env: ImageEnv,
  io: Io,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const api = env.api;
  if (!api?.token) throw new Error("GITLAB_TOKEN is not set");
  return io.fetch(`${api.url}/projects/${encodeURIComponent(api.project)}${path}`, {
    method,
    headers: {
      "PRIVATE-TOKEN": api.token,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(env: ImageEnv, io: Io, method: string, path: string, body?: unknown) {
  const response = await request(env, io, method, path, body);
  if (!response.ok) {
    throw new Error(
      `${method} ${path}: ${response.status} ${(await response.text()).slice(0, 300)}`,
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

interface ReleaseLink {
  name: string;
  url: string;
  link_type: string;
}

/** The digests a release records for its image. */
async function recordedDigests(env: ImageEnv, io: Io, gitTag: string): Promise<string[]> {
  const links = await json<ReleaseLink[]>(
    env,
    io,
    "GET",
    `/releases/${encodeURIComponent(gitTag)}/assets/links`,
  );
  return links
    .filter((link) => link.link_type === "image")
    .map((link) => digestOfUrl(link.url))
    .filter((digest): digest is string => digest !== null);
}

/** Record `digest` on the release of `gitTag`, once; refuse a release that records another. */
export async function recordDigest(
  env: ImageEnv,
  io: Io,
  gitTag: string,
  version: string,
  digest: string,
): Promise<void> {
  if (!env.api?.token) {
    throw new Error(
      `GITLAB_TOKEN is not set, so the release ${gitTag} cannot record its image digest, and a ` +
        "deploy of this version would refuse it. Set the variable and run the job again: the " +
        "image is not pushed twice.",
    );
  }
  const path = `/releases/${encodeURIComponent(gitTag)}`;
  for (let attempt = 1; ; attempt++) {
    const response = await request(env, io, "GET", path);
    if (response.ok) break;
    if (response.status !== 404 || attempt >= RELEASE_WAIT.attempts) {
      throw new Error(`GET ${path}: ${response.status}, and the image digest is not recorded`);
    }
    io.log(`waiting for the release ${gitTag} (attempt ${attempt})`);
    await io.sleep(RELEASE_WAIT.ms);
  }
  const recorded = await recordedDigests(env, io, gitTag);
  if (recorded.includes(digest)) {
    io.log(`the release ${gitTag} already records ${digest}`);
    return;
  }
  if (recorded.length > 0) {
    throw new Error(
      `the release ${gitTag} records the image ${recorded.join(", ")}, not ${digest}: refusing to ` +
        "record a second",
    );
  }
  await json(env, io, "POST", `${path}/assets/links`, {
    name: `Container image ${version}`,
    url: manifestUrl(env.image, digest),
    link_type: "image",
  });
  io.log(`the release ${gitTag} records ${digest}`);
}

/**
 * `latest` is stable releases only. The first default-branch build after
 * this change finds the `latest` older builds pushed, and removes it.
 */
export async function retireLatest(env: ImageEnv, io: Io): Promise<void> {
  const latest = inspectImage(io, `${env.image}:latest`);
  if (latest === null) return;
  const version = parseVersion(latest.labels[VERSION_LABEL] ?? "");
  if (version !== null && version.rc === undefined) return;
  if (!env.api?.token) {
    io.log(
      `${env.image}:latest names a build that is not a stable release (${latest.digest}); ` +
        "with GITLAB_TOKEN set, this job deletes it",
    );
    return;
  }
  const repositories = await json<{ id: number; location: string }[]>(
    env,
    io,
    "GET",
    "/registry/repositories?per_page=100",
  );
  const repository = repositories.find((candidate) => candidate.location === env.image);
  if (repository === undefined) throw new Error(`no registry repository at ${env.image}`);
  await json(env, io, "DELETE", `/registry/repositories/${repository.id}/tags/latest`);
  io.log(`deleted ${env.image}:latest (${latest.digest}): it was not a stable release`);
}

/** The `v*` git tags that are releases. */
function releasedVersions(io: Io, env: ImageEnv): Version[] {
  if (env.released) return env.released;
  if (!env.repositoryUrl)
    throw new Error("CI_REPOSITORY_URL is not set: cannot read the release tags");
  return check(io, "git", ["ls-remote", "--tags", "--refs", env.repositoryUrl], true)
    .split("\n")
    .map((line) => /\trefs\/tags\/(v\d+\.\d+\.\d+(?:-rc\.\d+)?)$/.exec(line)?.[1])
    .filter((tag): tag is string => tag !== undefined)
    .map((tag) => parseVersion(tag)!);
}

/** A project's build (M82 T82.6): its version, its exact tag once, its rolling tag moved. */
async function publishProject(
  env: ImageEnv & { project: ProjectRef },
  io: Io,
): Promise<{ ref: string; tags: string[] }> {
  const plan = planProjectImage(
    env.project,
    {
      ...(env.tag ? { tag: env.tag } : {}),
      ...(env.branch ? { branch: env.branch } : {}),
      ...(env.defaultBranch ? { defaultBranch: env.defaultBranch } : {}),
    },
    env.counter ?? "",
  );
  if (plan.kind === "none") {
    io.log(plan.reason);
    return { ref: "", tags: [] };
  }
  const [first, ...rest] = plan.tags;
  if (first === undefined) throw new Error("a project's build has no tag to push");
  const existing = inspectImage(io, `${env.image}:${first}`);
  const decision = pushDecision(first, existing, env.commit);
  if (decision.action === "refuse") throw new Error(decision.reason);
  let digest: string;
  if (decision.action === "skip") {
    io.log(`${first} exists, built from ${env.commit}: not pushed again`);
    digest = existing!.digest;
  } else {
    check(io, "docker", [
      "build",
      "--provenance=false",
      "--cache-from",
      `${env.image}:cache`,
      "--build-arg",
      `QUARKINO_VERSION=${plan.version}`,
      "--build-arg",
      `QUARKINO_COMMIT=${env.commit}`,
      "--build-arg",
      `QUARKINO_BUILD_DATE=${env.buildDate}`,
      ...(env.source ? ["--label", `org.opencontainers.image.source=${env.source}`] : []),
      ...(plan.gitTag ? ["--label", `org.opencontainers.image.ref.name=${plan.gitTag}`] : []),
      "--tag",
      `${env.image}:${first}`,
      "-f",
      env.dockerfile,
      env.context,
    ]);
    check(io, "docker", ["push", `${env.image}:${first}`]);
    const pushed = inspectImage(io, `${env.image}:${first}`);
    if (pushed === null)
      throw new Error(`${env.image}:${first} is not in the registry after its push`);
    digest = pushed.digest;
  }
  const tags = [first, ...rest];
  for (const tag of rest) retag(io, env.image, tag, digest);
  if (rest.length > 0) {
    retag(io, env.image, "cache", digest);
    tags.push("cache");
  }
  io.log(
    `${plan.version}: keep these tags in the project's registry cleanup policy ` +
      `(name_regex_keep): ${projectKeepTags(env.project.name)}`,
  );
  const ref = `${env.image}@${digest}`;
  io.writeFile(env.dotenv, `IMAGE_DIGEST_REF=${ref}\n`);
  io.log(`${tags.join(", ")} -> ${ref}`);
  return { ref, tags };
}

/** Build, push and tag this pipeline's image; write its digest for the deploy job. */
export async function publish(env: ImageEnv, io: Io): Promise<{ ref: string; tags: string[] }> {
  if (env.project) return publishProject({ ...env, project: env.project }, io);
  const plan = planImage(
    {
      ...(env.tag ? { tag: env.tag } : {}),
      ...(env.branch ? { branch: env.branch } : {}),
      ...(env.defaultBranch ? { defaultBranch: env.defaultBranch } : {}),
    },
    env.tag ? releasedVersions(io, env) : [],
  );
  const build = (tag: string) =>
    check(io, "docker", [
      "build",
      // Docker 23+ wraps a build in an OCI index to carry a provenance
      // attestation, and GitLab's registry refuses the push of that index
      // (`blob unknown to registry`). A plain manifest pushes.
      "--provenance=false",
      "--cache-from",
      `${env.image}:cache`,
      "--build-arg",
      `QUARKINO_VERSION=${plan.version}`,
      "--build-arg",
      `QUARKINO_COMMIT=${env.commit}`,
      "--build-arg",
      `QUARKINO_BUILD_DATE=${env.buildDate}`,
      ...(env.source ? ["--label", `org.opencontainers.image.source=${env.source}`] : []),
      "--tag",
      `${env.image}:${tag}`,
      "-f",
      env.dockerfile,
      env.context,
    ]);
  const pushed = (tag: string) => {
    check(io, "docker", ["push", `${env.image}:${tag}`]);
    const image = inspectImage(io, `${env.image}:${tag}`);
    if (image === null)
      throw new Error(`${env.image}:${tag} is not in the registry after its push`);
    return image.digest;
  };

  let digest: string;
  let tags: string[];
  if (plan.kind === "edge") {
    build("edge");
    digest = pushed("edge");
    retag(io, env.image, "cache", digest);
    await retireLatest(env, io);
    tags = ["edge", "cache"];
  } else {
    const existing = inspectImage(io, `${env.image}:${plan.version}`);
    const decision = pushDecision(plan.version, existing, env.commit);
    if (decision.action === "refuse") throw new Error(decision.reason);
    if (decision.action === "skip") {
      io.log(`${plan.version} exists, built from ${env.commit}: not pushed again`);
      digest = existing!.digest;
    } else {
      build(plan.version);
      digest = pushed(plan.version);
    }
    for (const tag of plan.rolling) retag(io, env.image, tag, digest);
    if (env.record) await recordDigest(env, io, plan.gitTag, plan.version, digest);
    tags = [plan.version, ...plan.rolling];
  }
  const ref = `${env.image}@${digest}`;
  io.writeFile(env.dotenv, `IMAGE_DIGEST_REF=${ref}\n`);
  io.log(`${tags.join(", ")} -> ${ref}`);
  return { ref, tags };
}

/**
 * The image a stage deploy pins: with `tag`, that release resolved to its
 * digest and checked against the digest its release records; without, the
 * digest this pipeline's build pushed. Never the name `edge` or `latest`.
 */
export async function deployTarget(
  env: ImageEnv,
  io: Io,
  input: { tag?: string; digestRef?: string },
): Promise<string> {
  if (input.tag) {
    const version = parseVersion(input.tag);
    if (version === null) {
      throw new Error(
        `TAG=${input.tag} is not a release version: a deploy pins a release or a digest`,
      );
    }
    const exact = formatVersion(version);
    const found = inspectImage(io, `${env.image}:${exact}`);
    if (found === null) throw new Error(`there is no image ${env.image}:${exact}`);
    if (!env.api?.token) {
      throw new Error(
        `GITLAB_TOKEN is not set, so the digest the release v${exact} records cannot be read, and ` +
          "a release is deployed only when its tag still matches it",
      );
    }
    const recorded = await recordedDigests(env, io, `v${exact}`);
    if (recorded.length === 0) {
      throw new Error(
        `the release v${exact} records no image digest: refusing a tag nothing vouches for`,
      );
    }
    if (!recorded.includes(found.digest)) {
      throw new Error(
        `${env.image}:${exact} is ${found.digest}, and the release v${exact} records ` +
          `${recorded.join(", ")}: the tag was overwritten, refusing it`,
      );
    }
    return `${env.image}@${found.digest}`;
  }
  const prefix = `${env.image}@`;
  const digest = input.digestRef?.startsWith(prefix) ? input.digestRef.slice(prefix.length) : "";
  if (!DIGEST.test(digest)) {
    throw new Error(
      `nothing to deploy: IMAGE_DIGEST_REF is ${JSON.stringify(input.digestRef ?? "")}, not ` +
        `${prefix}sha256:… from this pipeline's build. A deploy pins a digest, never edge or latest (D-005 §3).`,
    );
  }
  return input.digestRef!;
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

/** The job's environment, and the flags a rehearsal against a scratch repository sets. */
export function envFrom(args: readonly string[], vars: NodeJS.ProcessEnv): ImageEnv {
  const released = option(args, "--released");
  const image = option(args, "--image") ?? vars.CI_REGISTRY_IMAGE;
  if (!image) throw new Error("CI_REGISTRY_IMAGE is not set");
  return {
    image,
    commit: vars.CI_COMMIT_SHA ?? "unknown",
    ...(vars.CI_COMMIT_TAG ? { tag: vars.CI_COMMIT_TAG } : {}),
    ...(vars.CI_COMMIT_BRANCH ? { branch: vars.CI_COMMIT_BRANCH } : {}),
    ...(vars.CI_DEFAULT_BRANCH ? { defaultBranch: vars.CI_DEFAULT_BRANCH } : {}),
    buildDate: vars.CI_JOB_STARTED_AT ?? new Date().toISOString(),
    ...(vars.CI_PROJECT_URL ? { source: vars.CI_PROJECT_URL } : {}),
    ...(vars.CI_API_V4_URL && vars.CI_PROJECT_ID
      ? {
          api: {
            url: vars.CI_API_V4_URL,
            project: vars.CI_PROJECT_ID,
            ...(vars.GITLAB_TOKEN ? { token: vars.GITLAB_TOKEN } : {}),
          },
        }
      : {}),
    ...(vars.CI_REPOSITORY_URL ? { repositoryUrl: vars.CI_REPOSITORY_URL } : {}),
    ...(released !== undefined
      ? {
          released: released
            .split(",")
            .filter((text) => text !== "")
            .map((text) => {
              const version = parseVersion(text);
              if (version === null) throw new Error(`--released: ${text} is not a version`);
              return version;
            }),
        }
      : {}),
    dockerfile: option(args, "--dockerfile") ?? "Dockerfile",
    context: option(args, "--context") ?? ".",
    dotenv: option(args, "--dotenv") ?? "image.env",
    record: !args.includes("--no-record"),
    ...projectFrom(option(args, "--project-file") ?? "projects/project.json", vars),
  };
}

/** A fork's `projects/project.json` and build counter, or nothing in the core's checkout. */
function projectFrom(
  file: string,
  vars: NodeJS.ProcessEnv,
): { project?: ProjectRef; counter?: string } {
  if (!existsSync(file)) return {};
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<ProjectRef>;
  if (typeof parsed.name !== "string" || typeof parsed.core !== "string") {
    throw new Error(`${file} has no "name" and "core": it is not a project file`);
  }
  return {
    project: { name: parsed.name, core: parsed.core },
    ...(vars.CI_PIPELINE_IID ? { counter: vars.CI_PIPELINE_IID } : {}),
  };
}

const realIo: Io = {
  run: (command, args, capture) => {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  },
  fetch: (url, init) => fetch(url, init),
  log: (line) => console.error(`image: ${line}`),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  writeFile: (path, content) => writeFileSync(path, content),
};

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "release-tags") {
    // GitHub: the tags to push for a version, one per line, read from the
    // checkout's `v*` tags. Needs no registry and no CI variable.
    const tags = check(realIo, "git", ["tag", "--list", "v*"], true).split("\n");
    console.log(releaseTagsFor(args[0] ?? "", tags).join("\n"));
    return;
  }
  const env = envFrom(args, process.env);
  if (command === "publish") {
    await publish(env, realIo);
  } else if (command === "deploy-target") {
    const ref = await deployTarget(env, realIo, {
      ...(process.env.TAG ? { tag: process.env.TAG } : {}),
      ...(process.env.IMAGE_DIGEST_REF ? { digestRef: process.env.IMAGE_DIGEST_REF } : {}),
    });
    console.log(ref);
  } else {
    throw new Error(
      "usage: image.ts publish | deploy-target [--image …] [--released a,b] [--no-record] | release-tags <version>",
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`image: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
