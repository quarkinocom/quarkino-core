import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Signs a release's image and attaches its SBOM as a signed attestation
 * (#1224), in the `sign_image` job of a release tag's pipeline.
 *
 * The key is a pair the owner made on his own machine (`docs/supply-chain.md`):
 * the private half, encrypted with a password, is a protected CI variable,
 * `COSIGN_PRIVATE_KEY`, beside `COSIGN_PASSWORD`; the public half is
 * `cosign.pub` in the repository. Until the variables exist the job says so and
 * passes: there is nothing to sign with, and that is not the release's fault.
 * Once they do, a signature that cannot be made fails the job.
 *
 * Keyless signing (an OIDC token exchanged for a short-lived Fulcio
 * certificate) is not used: the public Sigstore instance trusts GitLab.com's
 * OIDC issuer, not a self-managed GitLab's, and GitLab documents keyless
 * signing for GitLab.com only. Nothing is written to the public transparency
 * log (`--tlog-upload=false`): the key pair is the root of trust, the job then
 * needs no service outside this GitLab, and a release's digest is not
 * published to a public log. Verification says so with
 * `--insecure-ignore-tlog=true`.
 *
 * Runs in `ci/sign.Dockerfile` with Alpine's Node, which strips the types
 * itself, so this file imports nothing but Node's own modules.
 */

/** The asset the release job attaches (`scripts/sbom/bom.ts`, `SBOM_FILE`). */
export const SBOM_ASSET = "sbom.cdx.json";
/** Where the public half of the signing key is kept, once the owner commits it. */
export const PUBLIC_KEY = "cosign.pub";
const RELEASE_TAG = /^v(\d+\.\d+\.\d+(?:-rc\.\d+)?)$/;
const DIGEST_REF = /^[^@\s]+@sha256:[0-9a-f]{64}$/;

export type Decision =
  | { sign: false; message: string }
  | { sign: true; image: string; gitTag: string; version: string; key: string };

/**
 * Whether to sign, and what with. Never prints a variable's value: a key or a
 * password in the job's log is a key or a password given away.
 */
export function decide(
  env: Readonly<Record<string, string | undefined>>,
  isFile: (path: string) => boolean,
): Decision {
  const image = env.IMAGE_DIGEST_REF ?? "";
  if (!env.COSIGN_PRIVATE_KEY) {
    return {
      sign: false,
      message:
        `COSIGN_PRIVATE_KEY is not set, so ${image || "the image"} is not signed. Signing ` +
        "starts once the owner creates the protected variables COSIGN_PRIVATE_KEY and " +
        "COSIGN_PASSWORD (docs/supply-chain.md). A protected variable reaches a protected ref " +
        "only: the release tags must be protected too.",
    };
  }
  if (!env.COSIGN_PASSWORD) {
    throw new Error(
      "COSIGN_PRIVATE_KEY is set and COSIGN_PASSWORD is not: the key cannot be decrypted. " +
        "Create COSIGN_PASSWORD (protected, masked) as docs/supply-chain.md says.",
    );
  }
  const value = env.COSIGN_PRIVATE_KEY;
  let key: string;
  if (isFile(value))
    key = value; // a File variable: the job is handed its path
  else if (value.includes("-----BEGIN")) key = "env://COSIGN_PRIVATE_KEY";
  else {
    throw new Error(
      "COSIGN_PRIVATE_KEY is neither a file nor a key in PEM form. Paste the whole of " +
        "cosign.key, BEGIN and END lines included, as docs/supply-chain.md says.",
    );
  }
  if (!DIGEST_REF.test(image)) {
    throw new Error(
      `IMAGE_DIGEST_REF is ${JSON.stringify(image)}, not <image>@sha256:<digest>: the build ` +
        "job hands on the digest it pushed, and only a digest is signed, never a tag.",
    );
  }
  const tag = RELEASE_TAG.exec(env.CI_COMMIT_TAG ?? "");
  if (!tag)
    throw new Error(`CI_COMMIT_TAG is ${JSON.stringify(env.CI_COMMIT_TAG)}, not a release tag`);
  return { sign: true, image, gitTag: tag[0], version: tag[1]!, key };
}

/** The cosign commands, in order: sign, attest, then verify both with the committed public key. */
export function cosignSteps(
  image: string,
  key: string,
  predicate: string,
  publicKey: string | null,
): string[][] {
  const steps = [
    ["sign", "--yes", "--key", key, "--tlog-upload=false", image],
    [
      "attest",
      "--yes",
      "--key",
      key,
      "--tlog-upload=false",
      "--type",
      "cyclonedx",
      "--predicate",
      predicate,
      image,
    ],
  ];
  if (publicKey === null) return steps;
  return [
    ...steps,
    ["verify", "--key", publicKey, "--insecure-ignore-tlog=true", image],
    [
      "verify-attestation",
      "--key",
      publicKey,
      "--insecure-ignore-tlog=true",
      "--type",
      "cyclonedx",
      image,
    ],
  ];
}

interface ReleaseLink {
  name?: string;
  url?: string;
  direct_asset_url?: string;
}

/** The release's SBOM, checked to be a CycloneDX document of this version. */
export async function releaseSbom(
  env: Readonly<Record<string, string | undefined>>,
  fetcher: typeof fetch,
  gitTag: string,
  version: string,
): Promise<string> {
  const api = (env.CI_API_V4_URL ?? "").replace(/\/$/, "");
  if (!api || !env.CI_PROJECT_ID || !env.CI_JOB_TOKEN) {
    throw new Error("CI_API_V4_URL, CI_PROJECT_ID and CI_JOB_TOKEN are needed to read the release");
  }
  const headers = { "JOB-TOKEN": env.CI_JOB_TOKEN };
  const path = `${api}/projects/${env.CI_PROJECT_ID}/releases/${encodeURIComponent(gitTag)}`;
  const response = await fetcher(path, { headers });
  if (!response.ok) throw new Error(`GET the release ${gitTag}: ${response.status}`);
  const release = (await response.json()) as { assets?: { links?: ReleaseLink[] } };
  const link = release.assets?.links?.find((candidate) => candidate.name === SBOM_ASSET);
  const url = link?.direct_asset_url ?? link?.url;
  if (!url) throw new Error(`the release ${gitTag} has no ${SBOM_ASSET} asset to attest`);
  const asset = await fetcher(url, { headers });
  if (!asset.ok) throw new Error(`GET ${SBOM_ASSET} of ${gitTag}: ${asset.status}`);
  const text = await asset.text();
  let bom: { bomFormat?: string; metadata?: { component?: { version?: string } } };
  try {
    bom = JSON.parse(text) as typeof bom;
  } catch {
    throw new Error(`${SBOM_ASSET} of ${gitTag} is not JSON`);
  }
  if (bom.bomFormat !== "CycloneDX" || bom.metadata?.component?.version !== version) {
    throw new Error(
      `${SBOM_ASSET} of ${gitTag} is not a CycloneDX document of ${version} ` +
        `(bomFormat ${JSON.stringify(bom.bomFormat)}, version ` +
        `${JSON.stringify(bom.metadata?.component?.version)})`,
    );
  }
  return text;
}

function cosign(args: readonly string[], input?: string): void {
  const result = spawnSync("cosign", args, {
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    ...(input === undefined ? {} : { input }),
  });
  if (result.status !== 0) throw new Error(`cosign ${args[0]} failed (exit ${result.status})`);
}

async function main(): Promise<void> {
  const decision = decide(process.env, (path) => existsSync(path) && statSync(path).isFile());
  if (!decision.sign) {
    console.log(`sign_image: ${decision.message}`);
    return;
  }
  const scratch = mkdtempSync(join(tmpdir(), "sign-"));
  try {
    const predicate = join(scratch, SBOM_ASSET);
    writeFileSync(
      predicate,
      await releaseSbom(process.env, fetch, decision.gitTag, decision.version),
    );
    // cosign reads the registry's credentials from its own login; the
    // password goes in on stdin, never on the command line.
    cosign(
      [
        "login",
        process.env.CI_REGISTRY ?? "",
        "--username",
        process.env.CI_REGISTRY_USER ?? "",
        "--password-stdin",
      ],
      process.env.CI_REGISTRY_PASSWORD ?? "",
    );
    const publicKey = existsSync(PUBLIC_KEY) ? PUBLIC_KEY : null;
    for (const step of cosignSteps(decision.image, decision.key, predicate, publicKey)) {
      console.log(`sign_image: cosign ${step[0]} ${decision.image}`);
      cosign(step);
    }
    if (publicKey === null) {
      console.log(
        `sign_image: signed, and not verified here: ${PUBLIC_KEY} is not in the repository yet. ` +
          "Commit the public half of the key (docs/supply-chain.md).",
      );
    } else {
      console.log(`sign_image: ${decision.image} is signed and its SBOM attested, both verified.`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error: unknown) => {
    console.error(`sign_image: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
