import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { SBOM_FILE } from "../../../scripts/sbom/bom.js";
import {
  cosignSteps,
  decide,
  PUBLIC_KEY,
  releaseSbom,
  SBOM_ASSET,
} from "../../../scripts/release/sign.js";

/**
 * Signing a release's image and attesting its SBOM (#1224): the decision, the
 * cosign commands and the release's asset, without cosign, a key or GitLab.
 * The job itself is proved by a release pipeline only, once the owner has
 * created the two variables (docs/supply-chain.md).
 */

const DIGEST = `sha256:${"a".repeat(64)}`;
const IMAGE = `registry.example/core/app@${DIGEST}`;
const PEM =
  "-----BEGIN ENCRYPTED SIGSTORE PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED SIGSTORE PRIVATE KEY-----\n";
const ENV = {
  COSIGN_PRIVATE_KEY: "/builds/tmp/COSIGN_PRIVATE_KEY",
  COSIGN_PASSWORD: "a-password-only-tests-know",
  IMAGE_DIGEST_REF: IMAGE,
  CI_COMMIT_TAG: "v1.2.0",
};
const files =
  (...paths: string[]) =>
  (path: string) =>
    paths.includes(path);

describe("whether a release's image is signed (#1224)", () => {
  it("is not, and says how to start, while the key does not exist", () => {
    const decision = decide({ ...ENV, COSIGN_PRIVATE_KEY: undefined }, files());
    expect(decision.sign).toBe(false);
    if (decision.sign) return;
    expect(decision.message).toContain("COSIGN_PRIVATE_KEY is not set");
    expect(decision.message).toContain(IMAGE);
    expect(decision.message).toContain("docs/supply-chain.md");
    expect(decision.message).toContain("protected ref");
  });

  it("is, with a File variable's path or with the key itself, and the release's version", () => {
    expect(decide(ENV, files(ENV.COSIGN_PRIVATE_KEY))).toEqual({
      sign: true,
      image: IMAGE,
      gitTag: "v1.2.0",
      version: "1.2.0",
      key: ENV.COSIGN_PRIVATE_KEY,
    });
    expect(decide({ ...ENV, COSIGN_PRIVATE_KEY: PEM }, files())).toMatchObject({
      sign: true,
      key: "env://COSIGN_PRIVATE_KEY",
    });
    expect(
      decide({ ...ENV, CI_COMMIT_TAG: "v1.2.0-rc.3" }, files(ENV.COSIGN_PRIVATE_KEY)),
    ).toMatchObject({ version: "1.2.0-rc.3" });
  });

  it("refuses half a configuration, a key it cannot read, a tag, or a ref that is not a release", () => {
    const key = files(ENV.COSIGN_PRIVATE_KEY);
    expect(() => decide({ ...ENV, COSIGN_PASSWORD: undefined }, key)).toThrow(
      /COSIGN_PASSWORD is not/,
    );
    expect(() => decide({ ...ENV, COSIGN_PRIVATE_KEY: "nonsense" }, files())).toThrow(
      /neither a file nor a key/,
    );
    expect(() =>
      decide({ ...ENV, IMAGE_DIGEST_REF: "registry.example/core/app:1.2.0" }, key),
    ).toThrow(/only a digest is signed/);
    expect(() => decide({ ...ENV, IMAGE_DIGEST_REF: undefined }, key)).toThrow(/IMAGE_DIGEST_REF/);
    expect(() => decide({ ...ENV, CI_COMMIT_TAG: "main" }, key)).toThrow(/not a release tag/);
  });

  it("never puts the key or the password in what it says", () => {
    const said: string[] = [];
    const record = (fn: () => unknown) => {
      try {
        said.push(JSON.stringify(fn()));
      } catch (error) {
        said.push((error as Error).message);
      }
    };
    record(() => decide({ ...ENV, COSIGN_PRIVATE_KEY: undefined }, files()));
    record(() => decide({ ...ENV, COSIGN_PRIVATE_KEY: PEM, COSIGN_PASSWORD: undefined }, files()));
    record(() => decide({ ...ENV, COSIGN_PRIVATE_KEY: "nonsense-secret" }, files()));
    record(() => decide({ ...ENV, COSIGN_PRIVATE_KEY: PEM, CI_COMMIT_TAG: "x" }, files()));
    for (const line of said) {
      expect(line).not.toContain("AAAA");
      expect(line).not.toContain("nonsense-secret");
      expect(line).not.toContain(ENV.COSIGN_PASSWORD);
    }
  });
});

describe("the cosign commands", () => {
  it("sign the digest and attest the SBOM as CycloneDX, with the key, and nothing to the public log", () => {
    expect(cosignSteps(IMAGE, "/k", "/tmp/sbom.cdx.json", null)).toEqual([
      ["sign", "--yes", "--key", "/k", "--tlog-upload=false", IMAGE],
      [
        "attest",
        "--yes",
        "--key",
        "/k",
        "--tlog-upload=false",
        "--type",
        "cyclonedx",
        "--predicate",
        "/tmp/sbom.cdx.json",
        IMAGE,
      ],
    ]);
  });

  it("then verify both with the committed public key, once there is one", () => {
    const steps = cosignSteps(IMAGE, "/k", "/p", PUBLIC_KEY);
    expect(steps.slice(2)).toEqual([
      ["verify", "--key", "cosign.pub", "--insecure-ignore-tlog=true", IMAGE],
      [
        "verify-attestation",
        "--key",
        "cosign.pub",
        "--insecure-ignore-tlog=true",
        "--type",
        "cyclonedx",
        IMAGE,
      ],
    ]);
  });
});

describe("the SBOM it attests is the release's own asset", () => {
  const env = {
    CI_API_V4_URL: "https://git.example/api/v4/",
    CI_PROJECT_ID: "689",
    CI_JOB_TOKEN: "job-token",
  };
  const bom = (version: string) =>
    JSON.stringify({ bomFormat: "CycloneDX", metadata: { component: { version } } });

  /** A GitLab that answers the release and its asset, and records what was asked. */
  function gitlab(links: { name: string; direct_asset_url?: string }[], asset: string) {
    const asked: { url: string; headers: unknown }[] = [];
    const fetcher = ((url: string, init?: { headers?: unknown }) => {
      asked.push({ url, headers: init?.headers });
      if (url.endsWith("/releases/v1.2.0")) {
        return Promise.resolve(Response.json({ assets: { links } }));
      }
      if (url === "https://git.example/asset") return Promise.resolve(new Response(asset));
      return Promise.resolve(new Response("", { status: 404 }));
    }) as typeof fetch;
    return { fetcher, asked };
  }

  it("is the file the release job attaches", () => {
    expect(SBOM_ASSET).toBe(SBOM_FILE);
  });

  it("is read through the release's link, with the job's token, and checked to be of this version", async () => {
    const { fetcher, asked } = gitlab(
      [
        { name: "openapi.json", direct_asset_url: "https://git.example/other" },
        { name: SBOM_ASSET, direct_asset_url: "https://git.example/asset" },
      ],
      bom("1.2.0"),
    );
    expect(await releaseSbom(env, fetcher, "v1.2.0", "1.2.0")).toBe(bom("1.2.0"));
    expect(asked.map((request) => request.url)).toEqual([
      "https://git.example/api/v4/projects/689/releases/v1.2.0",
      "https://git.example/asset",
    ]);
    for (const request of asked) expect(request.headers).toEqual({ "JOB-TOKEN": "job-token" });
  });

  it("is refused when it is missing, of another version, or not CycloneDX", async () => {
    await expect(releaseSbom(env, gitlab([], "").fetcher, "v1.2.0", "1.2.0")).rejects.toThrow(
      /has no sbom.cdx.json asset/,
    );
    const link = [{ name: SBOM_ASSET, direct_asset_url: "https://git.example/asset" }];
    await expect(
      releaseSbom(env, gitlab(link, bom("1.1.0")).fetcher, "v1.2.0", "1.2.0"),
    ).rejects.toThrow(/not a CycloneDX document of 1.2.0/);
    await expect(
      releaseSbom(env, gitlab(link, '{"bomFormat":"SPDX"}').fetcher, "v1.2.0", "1.2.0"),
    ).rejects.toThrow(/not a CycloneDX document/);
    await expect(
      releaseSbom(env, gitlab(link, "<xml/>").fetcher, "v1.2.0", "1.2.0"),
    ).rejects.toThrow(/not JSON/);
    await expect(releaseSbom({}, gitlab(link, "").fetcher, "v1.2.0", "1.2.0")).rejects.toThrow(
      /CI_JOB_TOKEN/,
    );
  });
});

describe("the sign_image job", () => {
  const CI = parse(
    readFileSync(join(import.meta.dirname, "../../../.gitlab-ci.yml"), "utf8"),
  ) as Record<
    string,
    { needs?: unknown[]; script?: string[]; interruptible?: boolean; image?: string }
  >;
  const job = CI.sign_image!;

  it("runs after the image is pushed, with its digest, and is never cut off halfway", () => {
    expect(job.needs).toEqual([{ job: "build_and_push_job" }, { job: "ci_images" }]);
    expect(job.script).toEqual([
      "node --disable-warning=ExperimentalWarning scripts/release/sign.ts",
    ]);
    expect(job.interruptible).toBe(false);
  });

  it("has cosign at a pinned version, checked against its published sha256", () => {
    const dockerfile = readFileSync(
      join(import.meta.dirname, "../../../ci/sign.Dockerfile"),
      "utf8",
    );
    expect(dockerfile).toMatch(/^ARG COSIGN_VERSION=v2\.6\.5$/m);
    expect(dockerfile).toMatch(/^ARG COSIGN_SHA256=[0-9a-f]{64}$/m);
    expect(dockerfile).toContain("sha256sum -c -");
  });
});
