/**
 * `spec:diff --against-release <tag|latest>` (M75 T75.1): the spec a release
 * promised, read from that release's assets.
 *
 * The release job attaches `docs/endpoints/openapi.json` to every release as a
 * generic package (`.releaserc.json`), and the release's asset links name it.
 * Read from there, not from the tag in git: the asset is what an integrator
 * downloads, and a clone in CI is twenty commits deep and holds no tags.
 */

/** The link name the release job gives the spec. */
export const SPEC_ASSET = "openapi.json";

export interface ReleaseSource {
  /** `CI_API_V4_URL`, e.g. `https://gitlab.example/api/v4`. */
  api: string;
  /** `CI_PROJECT_ID`. */
  project: string;
  /** The credential header: a job token in CI, a personal one by hand. */
  headers: Record<string, string>;
  fetch: typeof fetch;
}

export type ReleaseSpec =
  | { kind: "found"; tag: string; spec: unknown }
  /** `latest` was asked for and the project has released nothing yet. */
  | { kind: "no-release" };

interface Release {
  tag_name?: string;
  assets?: { links?: { name?: string; url?: string; direct_asset_url?: string }[] };
}

/** Where the comparison finds GitLab, from the environment CI and a shell both set. */
export function sourceFromEnv(env: NodeJS.ProcessEnv): Omit<ReleaseSource, "fetch"> | string {
  const api = env.CI_API_V4_URL;
  const project = env.CI_PROJECT_ID;
  if (!api || !project) {
    return "--against-release needs CI_API_V4_URL and CI_PROJECT_ID (CI sets both)";
  }
  const headers: Record<string, string> = env.GITLAB_TOKEN
    ? { "PRIVATE-TOKEN": env.GITLAB_TOKEN }
    : env.CI_JOB_TOKEN
      ? { "JOB-TOKEN": env.CI_JOB_TOKEN }
      : {};
  return { api: api.replace(/\/$/, ""), project, headers };
}

/**
 * The release's spec. `latest` with no release yet is an answer, not an error:
 * before the first release there is nothing promised. A named tag that does not
 * exist, or a release without the asset, throws: the comparison was asked for
 * and cannot be made, and passing would read as "no breaking changes".
 */
export async function releaseSpec(tag: string, source: ReleaseSource): Promise<ReleaseSpec> {
  const base = `${source.api}/projects/${encodeURIComponent(source.project)}/releases`;
  const url = tag === "latest" ? `${base}/permalink/latest` : `${base}/${encodeURIComponent(tag)}`;
  const response = await source.fetch(url, { headers: source.headers });
  if (response.status === 404 && tag === "latest") return { kind: "no-release" };
  if (!response.ok) {
    throw new Error(`could not read the release ${tag}: ${url} answered ${response.status}`);
  }
  const release = (await response.json()) as Release;
  const name = release.tag_name ?? tag;
  const link = release.assets?.links?.find((candidate) => candidate.name === SPEC_ASSET);
  const assetUrl = link?.url ?? link?.direct_asset_url;
  if (!assetUrl) {
    throw new Error(`the release ${name} carries no \`${SPEC_ASSET}\` asset to compare against`);
  }
  const asset = await source.fetch(assetUrl, { headers: source.headers });
  if (!asset.ok) {
    throw new Error(
      `could not download ${SPEC_ASSET} of ${name}: ${assetUrl} answered ${asset.status}`,
    );
  }
  return { kind: "found", tag: name, spec: (await asset.json()) as unknown };
}
