import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareVersions,
  deployTarget,
  digestOfUrl,
  envFrom,
  KEEP_TAGS,
  manifestUrl,
  parseVersion,
  planImage,
  planProjectImage,
  projectKeepTags,
  publish,
  pushDecision,
  releaseTags,
  releaseTagsFor,
  type ImageEnv,
  type Io,
  type RemoteImage,
} from "../../../scripts/release/image.js";

/**
 * The image job's decisions and its calls (M74 T74.4), over a registry and a
 * GitLab API that exist only in this test: which tags a version moves (AC1,
 * AC6), when `X.Y.Z` is pushed, skipped or refused (AC2), what `main` pushes
 * (AC3, AC7), what a release records and a deploy pins (AC5, AC8).
 */

const IMAGE = "registry.test:5050/group/project";
const COMMIT = "c".repeat(40);
const digest = (n: number) => `sha256:${String(n).repeat(64).slice(0, 64)}`;
const v = (text: string) => parseVersion(text)!;

describe("versions", () => {
  it("parses stable and rc versions, with or without the v", () => {
    expect(parseVersion("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion("1.0.0-rc.12")).toEqual({ major: 1, minor: 0, patch: 0, rc: 12 });
    for (const text of ["1.2", "v1.2.3.4", "1.2.3-beta.1", "latest", "v1.2.3-rc"]) {
      expect(parseVersion(text), text).toBeNull();
    }
  });

  it("orders an rc before its release, and numerically", () => {
    const sorted = ["1.10.0", "1.2.0", "1.2.0-rc.2", "1.2.0-rc.10", "0.9.9", "2.0.0-rc.1"]
      .map(v)
      .sort(compareVersions)
      .map((x) => `${x.major}.${x.minor}.${x.patch}${x.rc ? `-rc.${x.rc}` : ""}`);
    expect(sorted).toEqual(["0.9.9", "1.2.0-rc.2", "1.2.0-rc.10", "1.2.0", "1.10.0", "2.0.0-rc.1"]);
  });
});

describe("releaseTags: which tags a release moves", () => {
  const released = (...texts: string[]) => texts.map(v);

  it("pushes X.Y.Z, X.Y, X and latest for the newest stable release (AC1)", () => {
    expect(releaseTags(v("1.0.0"), released("1.0.0"))).toEqual(["1.0.0", "1.0", "1", "latest"]);
    expect(releaseTags(v("1.4.0"), released("1.0.0", "1.3.2", "1.4.0"))).toEqual([
      "1.4.0",
      "1.4",
      "1",
      "latest",
    ]);
  });

  it("moves only 1.1 for a backport 1.1.5 released after 1.3.0 (AC6)", () => {
    expect(releaseTags(v("1.1.5"), released("1.1.4", "1.2.0", "1.3.0", "1.1.5"))).toEqual([
      "1.1.5",
      "1.1",
    ]);
  });

  it("moves X.Y and X, not latest, for a backport on an older major", () => {
    expect(releaseTags(v("1.3.1"), released("1.3.0", "2.0.0", "1.3.1"))).toEqual([
      "1.3.1",
      "1.3",
      "1",
    ]);
  });

  it("never moves a rolling tag back: a re-run of an older release pushes its own tag only", () => {
    expect(releaseTags(v("1.2.0"), released("1.2.0", "1.2.1"))).toEqual(["1.2.0"]);
  });

  it("pushes only its own tag for an rc, and an rc never holds a rolling tag back", () => {
    expect(releaseTags(v("1.0.0-rc.3"), released("1.0.0-rc.2"))).toEqual(["1.0.0-rc.3"]);
    expect(releaseTags(v("1.0.0"), released("1.0.0-rc.9", "1.1.0-rc.1"))).toEqual([
      "1.0.0",
      "1.0",
      "1",
      "latest",
    ]);
  });
});

describe("releaseTagsFor: the GitHub workflow's question, from tag names", () => {
  it("pushes only its own tag for a candidate, and the rolling ones for a newest stable", () => {
    expect(releaseTagsFor("1.0.0-rc.1", [])).toEqual(["1.0.0-rc.1"]);
    expect(releaseTagsFor("1.0.0-rc.2", ["v1.0.0-rc.1", "v1.0.0-rc.2"])).toEqual(["1.0.0-rc.2"]);
    expect(releaseTagsFor("1.0.0", ["v1.0.0-rc.9", "v1.0.0", "baseline", ""])).toEqual([
      "1.0.0",
      "1.0",
      "1",
      "latest",
    ]);
    expect(releaseTagsFor("1.0.1", ["v1.0.0", "v1.1.0", "v1.0.1"])).toEqual(["1.0.1", "1.0"]);
  });

  it("refuses what is not a release version", () => {
    expect(() => releaseTagsFor("v1.0.0", [])).toThrow(/not a release version/);
    expect(() => releaseTagsFor("1.0.0+trial.1", [])).toThrow(/not a release version/);
    expect(() => releaseTagsFor("", [])).toThrow(/not a release version/);
  });
});

describe("planImage", () => {
  it("builds edge, as 0.0.0-development, on the default branch", () => {
    expect(planImage({ branch: "main", defaultBranch: "main" }, [])).toEqual({
      kind: "edge",
      version: "0.0.0-development",
    });
  });

  it("builds a release on a v tag, and refuses anything else", () => {
    expect(planImage({ tag: "v1.2.3" }, [v("1.2.3")])).toEqual({
      kind: "release",
      version: "1.2.3",
      gitTag: "v1.2.3",
      rolling: ["1.2", "1", "latest"],
    });
    expect(() => planImage({ tag: "1.2.3" }, [])).toThrow("1.2.3 is not a release tag");
    expect(() => planImage({ branch: "next", defaultBranch: "main" }, [])).toThrow(
      "an image is built for the default branch or a release tag, not next",
    );
  });
});

describe("pushDecision: the only immutability Free/CE has (AC2)", () => {
  const existing = (revision?: string): RemoteImage => ({
    digest: digest(1),
    labels: revision ? { "org.opencontainers.image.revision": revision } : {},
  });

  it("pushes a version that is not there, and skips one this commit built", () => {
    expect(pushDecision("1.2.3", null, COMMIT)).toEqual({ action: "push" });
    expect(pushDecision("1.2.3", existing(COMMIT), COMMIT)).toEqual({ action: "skip" });
  });

  it("refuses one another commit built, or one that records no commit, and says why", () => {
    expect(pushDecision("1.2.3", existing("d".repeat(40)), COMMIT)).toEqual({
      action: "refuse",
      reason: expect.stringMatching(
        /^1\.2\.3 exists \(sha256:1+\), built from d{40}, and this pipeline is c{40}\. A release image is never overwritten/,
      ),
    });
    expect(pushDecision("1.2.3", existing(), COMMIT)).toMatchObject({
      action: "refuse",
      reason: expect.stringContaining("built from an unrecorded commit"),
    });
  });
});

describe("the release's record of its image", () => {
  it("is the manifest's URL in the registry, from which the digest reads back", () => {
    const url = manifestUrl(IMAGE, digest(7));
    expect(url).toBe(`https://registry.test:5050/v2/group/project/manifests/${digest(7)}`);
    expect(digestOfUrl(url)).toBe(digest(7));
    expect(digestOfUrl("https://registry.test/v2/x/manifests/latest")).toBeNull();
  });
});

/** A registry, a git remote and a GitLab API, in memory; every call recorded. */
function fakeWorld(options: {
  registry?: Record<string, RemoteImage>;
  gitTags?: string[];
  releaseLinks?: { name: string; url: string; link_type: string }[] | null;
  releaseAppearsAfter?: number;
  repositories?: { id: number; location: string }[];
  /** A registry tool that wraps a manifest in an index whatever it is asked. */
  alwaysWrapsInAnIndex?: boolean;
}) {
  const registry = { ...options.registry };
  const calls: string[] = [];
  const logs: string[] = [];
  const files: Record<string, string> = {};
  let releaseChecks = 0;
  let nextDigest = 100;
  let links = options.releaseLinks === undefined ? [] : options.releaseLinks;
  const io: Io = {
    run: (command, args) => {
      calls.push(`${command} ${args.join(" ")}`);
      const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
      if (command === "git") {
        return ok(
          (options.gitTags ?? []).map((tag) => `${"a".repeat(40)}\trefs/tags/${tag}`).join("\n"),
        );
      }
      if (args[0] === "buildx" && args[2] === "inspect") {
        const found = registry[args[3]!];
        return found
          ? ok(
              JSON.stringify({
                manifest: { digest: found.digest },
                image: { config: { Labels: found.labels } },
              }),
            )
          : { status: 1, stdout: "", stderr: `ERROR: ${args[3]}: not found` };
      }
      if (args[0] === "buildx" && args[2] === "create") {
        const ref = args[args.indexOf("--tag") + 1]!;
        const source = args.at(-1)!;
        const from = Object.values(registry).find((image) => source.endsWith(`@${image.digest}`))!;
        // As the real tool does: a single source becomes an image index, with a
        // digest of its own, unless it is told not to prefer one.
        const plain = args.includes("--prefer-index=false") && !options.alwaysWrapsInAnIndex;
        registry[ref] = plain ? from : { ...from, digest: digest(7) };
        return ok();
      }
      if (args[0] === "build") {
        const tag = args[args.indexOf("--tag") + 1]!;
        const arg = (name: string) =>
          args.find((a) => a.startsWith(`${name}=`))!.slice(name.length + 1);
        registry[`built:${tag}`] = {
          digest: digest(nextDigest++),
          labels: {
            "org.opencontainers.image.revision": arg("QUARKINO_COMMIT"),
            "org.opencontainers.image.version": arg("QUARKINO_VERSION"),
          },
        };
        return ok();
      }
      if (args[0] === "push") {
        registry[args[1]!] = registry[`built:${args[1]}`]!;
        return ok();
      }
      throw new Error(`unexpected ${command} ${args.join(" ")}`);
    },
    fetch: async (url, init) => {
      const method = init?.method ?? "GET";
      const path = url.replace(/^https:\/\/gitlab\.test\/api\/v4\/projects\/7/, "");
      calls.push(`${method} ${path}`);
      const reply = (body: unknown, status = 200) =>
        new Response(status === 204 ? null : JSON.stringify(body), { status });
      if (/^\/releases\/[^/]+$/.test(path)) {
        releaseChecks++;
        return links === null || releaseChecks <= (options.releaseAppearsAfter ?? 0)
          ? reply({ message: "404 Not found" }, 404)
          : reply({ tag_name: decodeURIComponent(path.split("/")[2]!) });
      }
      if (path.endsWith("/assets/links") && method === "GET") return reply(links ?? []);
      if (path.endsWith("/assets/links") && method === "POST") {
        const body = JSON.parse(String(init!.body)) as {
          name: string;
          url: string;
          link_type: string;
        };
        links = [...(links ?? []), body];
        return reply(body, 201);
      }
      if (path === "/registry/repositories?per_page=100") return reply(options.repositories ?? []);
      if (method === "DELETE") return reply(undefined, 204);
      throw new Error(`unexpected ${method} ${path}`);
    },
    log: (line) => logs.push(line),
    sleep: async () => undefined,
    writeFile: (path, content) => {
      files[path] = content;
    },
  };
  return { io, registry, calls, logs, files, links: () => links };
}

const env = (overrides: Partial<ImageEnv> = {}): ImageEnv => ({
  image: IMAGE,
  commit: COMMIT,
  buildDate: "2026-09-29T19:00:00Z",
  source: "https://gitlab.test/group/project",
  api: { url: "https://gitlab.test/api/v4", project: "7", token: "token" },
  repositoryUrl: "https://gitlab.test/group/project.git",
  dockerfile: "Dockerfile",
  context: ".",
  dotenv: "image.env",
  record: true,
  ...overrides,
});

describe("publish on the default branch (AC3, AC7)", () => {
  it("pushes edge, points cache at its digest, and writes that digest for the deploy", async () => {
    const world = fakeWorld({});
    const result = await publish(env({ branch: "main", defaultBranch: "main" }), world.io);
    expect(result).toEqual({ ref: `${IMAGE}@${digest(100)}`, tags: ["edge", "cache"] });
    expect(world.registry[`${IMAGE}:edge`]!.labels).toEqual({
      "org.opencontainers.image.revision": COMMIT,
      "org.opencontainers.image.version": "0.0.0-development",
    });
    expect(world.registry[`${IMAGE}:cache`]!.digest).toBe(digest(100));
    expect(world.registry[`${IMAGE}:latest`]).toBeUndefined();
    expect(world.files["image.env"]).toBe(`IMAGE_DIGEST_REF=${IMAGE}@${digest(100)}\n`);
    const build = world.calls.find((call) => call.startsWith("docker build"))!;
    expect(build).toContain("--provenance=false");
    expect(build).toContain("QUARKINO_BUILD_DATE=2026-09-29T19:00:00Z");
    expect(build).toContain(
      "--label org.opencontainers.image.source=https://gitlab.test/group/project",
    );
  });

  it("deletes a latest that is not a stable release, and leaves one that is", async () => {
    const old = {
      digest: digest(9),
      labels: { "org.opencontainers.image.revision": "e".repeat(40) },
    };
    const world = fakeWorld({
      registry: { [`${IMAGE}:latest`]: old },
      repositories: [{ id: 42, location: IMAGE }],
    });
    await publish(env({ branch: "main", defaultBranch: "main" }), world.io);
    expect(world.calls).toContain("DELETE /registry/repositories/42/tags/latest");

    const stable = { digest: digest(9), labels: { "org.opencontainers.image.version": "1.0.0" } };
    const kept = fakeWorld({ registry: { [`${IMAGE}:latest`]: stable } });
    await publish(env({ branch: "main", defaultBranch: "main" }), kept.io);
    expect(kept.calls.filter((call) => call.startsWith("DELETE"))).toEqual([]);
  });

  it("says so, and deletes nothing, without GITLAB_TOKEN", async () => {
    const old = { digest: digest(9), labels: {} };
    const world = fakeWorld({ registry: { [`${IMAGE}:latest`]: old } });
    await publish(
      env({
        branch: "main",
        defaultBranch: "main",
        api: { url: "https://gitlab.test/api/v4", project: "7" },
      }),
      world.io,
    );
    expect(world.calls.filter((call) => call.startsWith("DELETE"))).toEqual([]);
    expect(world.logs).toContainEqual(
      expect.stringContaining("latest names a build that is not a stable release"),
    );
  });
});

describe("publish on a release tag (AC1, AC2, AC6, AC8)", () => {
  it("builds X.Y.Z with its version, moves the rolling tags to its digest, and records it", async () => {
    const world = fakeWorld({ gitTags: ["v1.0.0", "v1.1.0"] });
    const result = await publish(env({ tag: "v1.1.0" }), world.io);
    expect(result.tags).toEqual(["1.1.0", "1.1", "1", "latest"]);
    for (const tag of result.tags)
      expect(world.registry[`${IMAGE}:${tag}`]!.digest).toBe(digest(100));
    expect(world.registry[`${IMAGE}:1.1.0`]!.labels["org.opencontainers.image.version"]).toBe(
      "1.1.0",
    );
    expect(world.links()).toEqual([
      {
        name: "Container image 1.1.0",
        url: `https://registry.test:5050/v2/group/project/manifests/${digest(100)}`,
        link_type: "image",
      },
    ]);
    expect(world.calls).not.toContain("docker push " + `${IMAGE}:cache`);
  });

  it("fails when a rolling tag comes back with another digest than the release's", async () => {
    // 1.0.0: `1.0`, `1` and `latest` named an index around the image, with its
    // own digest, and the job logged the digest it had asked for.
    const world = fakeWorld({ gitTags: ["v1.0.0"], alwaysWrapsInAnIndex: true });
    await expect(publish(env({ tag: "v1.0.0" }), world.io)).rejects.toThrow(
      `${IMAGE}:1.0 names ${digest(7)} after the move, not ${digest(100)}`,
    );
  });

  it("moves only 1.1 for a backport after 1.3.0 (AC6)", async () => {
    const world = fakeWorld({ gitTags: ["v1.1.4", "v1.3.0", "v1.1.5"] });
    expect((await publish(env({ tag: "v1.1.5" }), world.io)).tags).toEqual(["1.1.5", "1.1"]);
    expect(world.registry[`${IMAGE}:latest`]).toBeUndefined();
  });

  it("pushes only the rc's own tag", async () => {
    const world = fakeWorld({ gitTags: ["v1.0.0-rc.1"] });
    expect((await publish(env({ tag: "v1.0.0-rc.1" }), world.io)).tags).toEqual(["1.0.0-rc.1"]);
  });

  it("re-run after a half push: skips the build and the push, still moves the rolling tags (AC2)", async () => {
    const half = { digest: digest(5), labels: { "org.opencontainers.image.revision": COMMIT } };
    const world = fakeWorld({ gitTags: ["v2.0.0"], registry: { [`${IMAGE}:2.0.0`]: half } });
    const result = await publish(env({ tag: "v2.0.0" }), world.io);
    expect(world.calls.filter((call) => /^docker (build|push) /.test(call))).toEqual([]);
    expect(result.ref).toBe(`${IMAGE}@${digest(5)}`);
    expect(world.registry[`${IMAGE}:latest`]!.digest).toBe(digest(5));
    expect(world.logs).toContainEqual(expect.stringContaining("2.0.0 exists, built from"));
  });

  it("fails before building or pushing anything when X.Y.Z is another commit's (AC2)", async () => {
    const other = {
      digest: digest(5),
      labels: { "org.opencontainers.image.revision": "d".repeat(40) },
    };
    const world = fakeWorld({ gitTags: ["v2.0.0"], registry: { [`${IMAGE}:2.0.0`]: other } });
    await expect(publish(env({ tag: "v2.0.0" }), world.io)).rejects.toThrow(
      "A release image is never overwritten",
    );
    expect(
      world.calls.filter((call) => !call.includes("imagetools inspect") && !call.startsWith("git")),
    ).toEqual([]);
  });

  it("waits for the release the release job creates, then records the digest once (AC8)", async () => {
    const world = fakeWorld({ gitTags: ["v1.0.0"], releaseAppearsAfter: 3 });
    await publish(env({ tag: "v1.0.0" }), world.io);
    expect(
      world.logs.filter((line) => line.startsWith("waiting for the release v1.0.0")),
    ).toHaveLength(3);
    expect(world.links()).toHaveLength(1);

    // A re-run finds its own record and adds none.
    await publish(env({ tag: "v1.0.0" }), world.io);
    expect(world.links()).toHaveLength(1);
  });

  it("refuses a release that already records another digest, and one it cannot record", async () => {
    const recorded = [{ name: "x", url: manifestUrl(IMAGE, digest(3)), link_type: "image" }];
    await expect(
      publish(
        env({ tag: "v1.0.0" }),
        fakeWorld({ gitTags: ["v1.0.0"], releaseLinks: recorded }).io,
      ),
    ).rejects.toThrow(`records the image ${digest(3)}, not ${digest(100)}`);
    await expect(
      publish(
        env({ tag: "v1.0.0", api: { url: "https://gitlab.test/api/v4", project: "7" } }),
        fakeWorld({ gitTags: ["v1.0.0"] }).io,
      ),
    ).rejects.toThrow(
      "GITLAB_TOKEN is not set, so the release v1.0.0 cannot record its image digest",
    );
  });

  it("records nothing with --no-record: a rehearsal against a scratch repository", async () => {
    const world = fakeWorld({});
    await publish(env({ tag: "v9.9.9", released: [v("9.9.9")], record: false }), world.io);
    expect(world.calls.filter((call) => call.includes("/releases/"))).toEqual([]);
    expect(world.calls.filter((call) => call.startsWith("git"))).toEqual([]);
  });

  it("fails on a registry error rather than taking it for a missing tag", async () => {
    const world = fakeWorld({ gitTags: ["v1.0.0"] });
    const run = world.io.run;
    world.io.run = (command, args, capture) =>
      args[2] === "inspect"
        ? { status: 1, stdout: "", stderr: "ERROR: failed to authorize: 401 Unauthorized" }
        : run(command, args, capture);
    await expect(publish(env({ tag: "v1.0.0" }), world.io)).rejects.toThrow(
      "cannot read registry.test:5050/group/project:1.0.0 from the registry: ERROR: failed to authorize",
    );
  });
});

describe("deployTarget: what a stage deploy pins (AC5, AC8)", () => {
  it("takes this pipeline's digest, and refuses a name", async () => {
    const world = fakeWorld({});
    const ref = `${IMAGE}@${digest(4)}`;
    expect(await deployTarget(env(), world.io, { digestRef: ref })).toBe(ref);
    for (const digestRef of [
      `${IMAGE}:edge`,
      `${IMAGE}:latest`,
      `other/image@${digest(4)}`,
      undefined,
    ]) {
      await expect(
        deployTarget(env(), world.io, digestRef === undefined ? {} : { digestRef }),
        String(digestRef),
      ).rejects.toThrow("A deploy pins a digest, never edge or latest");
    }
  });

  it("resolves a release tag to its digest when the release records that digest", async () => {
    const image = { digest: digest(6), labels: {} };
    const world = fakeWorld({
      registry: { [`${IMAGE}:1.2.3`]: image },
      releaseLinks: [
        { name: "Container image 1.2.3", url: manifestUrl(IMAGE, digest(6)), link_type: "image" },
      ],
    });
    expect(await deployTarget(env(), world.io, { tag: "v1.2.3" })).toBe(`${IMAGE}@${digest(6)}`);
  });

  it("refuses a tag whose digest is not the one its release records, or that records none", async () => {
    const overwritten = { digest: digest(8), labels: {} };
    const world = fakeWorld({
      registry: { [`${IMAGE}:1.2.3`]: overwritten },
      releaseLinks: [
        { name: "Container image 1.2.3", url: manifestUrl(IMAGE, digest(6)), link_type: "image" },
      ],
    });
    await expect(deployTarget(env(), world.io, { tag: "1.2.3" })).rejects.toThrow(
      `${IMAGE}:1.2.3 is ${digest(8)}, and the release v1.2.3 records ${digest(6)}: the tag was overwritten`,
    );
    const bare = fakeWorld({ registry: { [`${IMAGE}:1.2.3`]: overwritten } });
    await expect(deployTarget(env(), bare.io, { tag: "1.2.3" })).rejects.toThrow(
      "the release v1.2.3 records no image digest",
    );
    await expect(deployTarget(env(), bare.io, { tag: "edge" })).rejects.toThrow(
      "TAG=edge is not a release version",
    );
    await expect(deployTarget(env(), bare.io, { tag: "9.9.9" })).rejects.toThrow(
      "there is no image",
    );
    await expect(
      deployTarget(env({ api: { url: "https://gitlab.test/api/v4", project: "7" } }), bare.io, {
        tag: "1.2.3",
      }),
    ).rejects.toThrow(
      "GITLAB_TOKEN is not set, so the digest the release v1.2.3 records cannot be read",
    );
  });
});

describe("envFrom", () => {
  it("reads the job's variables, and the rehearsal's flags", () => {
    const vars = {
      CI_REGISTRY_IMAGE: IMAGE,
      CI_COMMIT_SHA: COMMIT,
      CI_COMMIT_TAG: "v1.0.0",
      CI_JOB_STARTED_AT: "2026-09-29T19:00:00Z",
      CI_API_V4_URL: "https://gitlab.test/api/v4",
      CI_PROJECT_ID: "7",
      GITLAB_TOKEN: "t",
    };
    expect(envFrom([], vars)).toMatchObject({
      image: IMAGE,
      tag: "v1.0.0",
      api: { url: "https://gitlab.test/api/v4", project: "7", token: "t" },
      dockerfile: "Dockerfile",
      record: true,
    });
    const rehearsal = envFrom(
      [
        "--image",
        `${IMAGE}/rehearsal`,
        "--released",
        "1.3.0,1.1.4",
        "--no-record",
        "--dockerfile",
        "x/Dockerfile",
      ],
      vars,
    );
    expect(rehearsal).toMatchObject({
      image: `${IMAGE}/rehearsal`,
      record: false,
      dockerfile: "x/Dockerfile",
    });
    expect(rehearsal.released).toEqual([v("1.3.0"), v("1.1.4")]);
    expect(() => envFrom([], {})).toThrow("CI_REGISTRY_IMAGE is not set");
  });
});

describe("the registry cleanup policy (AC4)", () => {
  it("keeps every tag this job can push, whatever the version", () => {
    const pushed = [
      ...releaseTags(v("1.0.0"), [v("1.0.0")]),
      ...releaseTags(v("12.34.56"), [v("12.34.56")]),
      ...releaseTags(v("2.0.0-rc.11"), []),
      "edge",
      "cache",
    ];
    for (const tag of pushed) expect(tag, tag).toMatch(KEEP_TAGS);
  });

  it("keeps the git tag's own spelling, and nothing that is not a release, edge or cache", () => {
    expect("v1.2.3").toMatch(KEEP_TAGS);
    for (const tag of [
      "throwaway",
      "1.2.3-beta.1",
      "sha-abc123",
      "1.2.3.4",
      "mr-42",
      "v1.2",
      "latest-old",
      "1.2.x",
      "rc",
    ]) {
      expect(tag, tag).not.toMatch(KEEP_TAGS);
    }
  });
});

describe("a project's image (M82 T82.6, D82.6)", () => {
  const trial = { name: "trial", core: "v2.0.0" };
  const main = { branch: "main", defaultBranch: "main" };

  it("carries the core release with the build counter as metadata, tagged with _ for + (AC5)", () => {
    expect(planProjectImage(trial, main, "7")).toEqual({
      kind: "project",
      version: "2.0.0+trial.7",
      tags: ["2.0.0_trial.7", "trial-edge"],
    });
    expect(planProjectImage({ name: "trial", core: "v2.0.0-rc.1" }, main, "12")).toMatchObject({
      version: "2.0.0-rc.1+trial.12",
      tags: ["2.0.0-rc.1_trial.12", "trial-edge"],
    });
  });

  it("builds the same version on a project tag, recording the tag, and moves no rolling tag", () => {
    expect(planProjectImage(trial, { tag: "trial-v1.4" }, "31")).toEqual({
      kind: "project",
      version: "2.0.0+trial.31",
      tags: ["2.0.0_trial.31"],
      gitTag: "trial-v1.4",
    });
  });

  it("🔴 builds nothing for a core tag in a fork's pipeline: the fork carries the core's tags", () => {
    for (const tag of ["v2.0.0", "v2.0.0-rc.1", "v1.0.1"]) {
      expect(planProjectImage(trial, { tag }, "8")).toMatchObject({ kind: "none" });
    }
  });

  it("refuses another branch, another tag, a counter that is no number and a name that is no slug", () => {
    expect(() =>
      planProjectImage(trial, { branch: "feature/x", defaultBranch: "main" }, "1"),
    ).toThrow("default branch or a trial-v… tag, not feature/x");
    expect(() => planProjectImage(trial, { tag: "release-1" }, "1")).toThrow(
      "neither a core tag nor a tag of trial",
    );
    expect(() => planProjectImage(trial, main, "")).toThrow("CI_PIPELINE_IID");
    expect(() => planProjectImage({ name: "Trial", core: "v2.0.0" }, main, "1")).toThrow("slug");
  });

  it("is a development build, under its rolling tag alone, while the core it carries is a commit", () => {
    expect(planProjectImage({ name: "trial", core: "b".repeat(40) }, main, "3")).toEqual({
      kind: "project",
      version: "0.0.0-development",
      tags: ["trial-edge"],
    });
  });

  it("publishes the exact tag once, moves trial-edge and cache to it, and pushes no tag of the core's shape (AC5, AC6)", async () => {
    const world = fakeWorld({});
    const result = await publish(env({ ...main, project: trial, counter: "7" }), world.io);
    expect(result.tags).toEqual(["2.0.0_trial.7", "trial-edge", "cache"]);
    expect(world.registry[`${IMAGE}:2.0.0_trial.7`]!.labels).toMatchObject({
      "org.opencontainers.image.version": "2.0.0+trial.7",
    });
    const build = world.calls.find((call) => call.startsWith("docker build "))!;
    expect(build).toContain("QUARKINO_VERSION=2.0.0+trial.7");
    for (const tag of Object.keys(world.registry)) {
      const name = tag.slice(tag.lastIndexOf(":") + 1);
      expect(name, tag).not.toMatch(/^(v?\d+\.\d+\.\d+(-rc\.\d+)?|\d+\.\d+|\d+|latest|edge)$/);
    }
    expect(world.logs.join("\n")).toContain(projectKeepTags("trial"));
    for (const tag of result.tags) expect(tag).toMatch(new RegExp(projectKeepTags("trial")));
    expect(world.files["image.env"]).toBe(`IMAGE_DIGEST_REF=${result.ref}\n`);

    const again = fakeWorld({ registry: world.registry });
    await publish(env({ ...main, project: trial, counter: "7" }), again.io);
    expect(again.calls.some((call) => call.startsWith("docker build "))).toBe(false);
  });

  it("publishes nothing for a core tag, and says why", async () => {
    const world = fakeWorld({});
    expect(await publish(env({ tag: "v2.0.0", project: trial, counter: "9" }), world.io)).toEqual({
      ref: "",
      tags: [],
    });
    expect(world.calls).toEqual([]);
    expect(world.logs.join("\n")).toContain("v2.0.0 is a core tag");
  });

  it("reads the project and the counter from the job, and nothing in the core's checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "image-project-"));
    try {
      const file = join(dir, "project.json");
      writeFileSync(file, JSON.stringify({ name: "trial", core: "v2.0.0", modules: [] }));
      expect(
        envFrom(["--project-file", file], { CI_REGISTRY_IMAGE: IMAGE, CI_PIPELINE_IID: "41" }),
      ).toMatchObject({ project: { name: "trial", core: "v2.0.0" }, counter: "41" });
      expect(
        envFrom(["--project-file", join(dir, "none.json")], { CI_REGISTRY_IMAGE: IMAGE }),
      ).not.toHaveProperty("project");
      // With no flag, the checkout's own file: none in the core's, which
      // builds the core's image; the project's in a fork, whose suite runs
      // this file too.
      expect("project" in envFrom([], { CI_REGISTRY_IMAGE: IMAGE })).toBe(
        existsSync("projects/project.json"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
