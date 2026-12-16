import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { KEEP_TAGS } from "../../../scripts/release/image.js";

/**
 * The images the CI jobs run in (#1306): what `ci/images.txt` records, what
 * the Dockerfiles are, and what `.gitlab-ci.yml` names, held together. No job
 * installs a system package at run time, which is what the images are for.
 */

const ROOT = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const IMAGES = read("ci/images.txt")
  .split("\n")
  .filter((line) => line.trim() !== "" && !line.startsWith("#"))
  .map((line) => {
    const [name, version, sha256] = line.split(" ");
    return { name: name!, version: version!, sha256: sha256! };
  });

type Job = {
  image?: string;
  stage?: string;
  needs?: (string | { job: string; optional?: boolean })[];
  before_script?: string[];
  script?: string[];
  after_script?: string[];
};
const CI = parse(read(".gitlab-ci.yml")) as Record<string, Job> & { stages: string[] };
const JOBS = Object.entries(CI).filter(
  (entry): entry is [string, Job] =>
    typeof entry[1] === "object" && !Array.isArray(entry[1]) && "stage" in entry[1],
);

describe("the CI images", () => {
  it("are the three the jobs need, each recorded with the Dockerfile it is", () => {
    expect(IMAGES.map((image) => image.name)).toEqual(["node", "docker", "sign"]);
    for (const image of IMAGES) {
      const actual = createHash("sha256")
        .update(readFileSync(join(ROOT, `ci/${image.name}.Dockerfile`)))
        .digest("hex");
      expect(
        image.sha256,
        `ci/${image.name}.Dockerfile changed: raise its version in ci/images.txt and in ` +
          ".gitlab-ci.yml, and record its sha256 there. A version in the registry is never rebuilt.",
      ).toBe(actual);
    }
  });

  it("carry versions the registry's cleanup policy keeps for good", () => {
    // Every other tag is removed after 14 days, and a job naming a removed
    // image does not start.
    for (const image of IMAGES) {
      expect(image.version, image.name).toMatch(/^[1-9]\d*$/);
      expect(KEEP_TAGS.test(image.version), image.name).toBe(true);
    }
  });

  it("are named by the jobs at the version recorded, and by no other", () => {
    const named = new Set<string>();
    for (const [job, definition] of JOBS) {
      const image = definition.image ?? "";
      const own = /^\$CI_REGISTRY_IMAGE\/ci-([a-z]+):(.+)$/.exec(image);
      if (!own) continue;
      const recorded = IMAGES.find((candidate) => candidate.name === own[1]);
      expect(recorded, `${job} names ${image}, which ci/images.txt does not record`).toBeDefined();
      expect(own[2], `${job} names ${image}`).toBe(recorded!.version);
      named.add(own[1]!);
    }
    expect([...named].sort()).toEqual(IMAGES.map((image) => image.name).sort());
  });

  it("hold what the jobs' scripts run, so no job installs a package when it runs", () => {
    const text = read(".gitlab-ci.yml")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(text).not.toMatch(/apt-get|apk add|apt install/);
    expect(read("ci/node.Dockerfile")).toMatch(/poppler-utils unzip/);
    expect(read("ci/docker.Dockerfile")).toMatch(
      /apk add --no-cache nodejs git openssh-client curl/,
    );
    // cosign for the signing job (#1224), on the base the Docker image has.
    expect(read("ci/sign.Dockerfile")).toMatch(/^FROM docker:28-cli$/m);
    expect(read("ci/sign.Dockerfile")).toMatch(/cosign-linux-amd64/);
  });
});

describe("the job that makes them", () => {
  const job = CI.ci_images!;

  it("runs first, in the plain Docker CLI: it cannot run in the image it makes", () => {
    expect(CI.stages[0]).toBe("prepare");
    expect(job.stage).toBe("prepare");
    expect(job.image).toBe("docker:28-cli");
    expect(job.script).toEqual(["sh scripts/ci/images.sh"]);
    // In every pipeline: a job that names an image may `needs:` it anywhere.
    expect(job).not.toHaveProperty("rules");
  });

  it("is waited for by every job that names an image and leaves the stage order", () => {
    // `needs:` starts a job as soon as what it names is done, whatever its
    // stage. One that names an image, and needs nothing that itself waits for
    // the image, would start beside this job and pull an image not yet pushed.
    const byName = new Map(JOBS);
    const resolved = (name: string): Job => {
      const definition = byName.get(name)!;
      const parent = (definition as { extends?: string }).extends;
      return parent ? { ...(CI[parent] as Job), ...definition } : definition;
    };
    const waits = (name: string, seen = new Set<string>()): boolean => {
      const definition = resolved(name);
      // No `needs:` is the stage order, and every stage comes after `prepare`.
      if (definition.needs === undefined) return true;
      if (seen.has(name)) return false;
      seen.add(name);
      return definition.needs.some((need) => {
        // An optional need may be absent from the pipeline, and then holds nothing back.
        if (typeof need !== "string" && need.optional) return false;
        const job = typeof need === "string" ? need : need.job;
        return job === "ci_images" || (byName.has(job) && waits(job, seen));
      });
    };
    for (const [name] of JOBS) {
      if (name.startsWith(".") || name === "ci_images") continue;
      if (!(resolved(name).image ?? "").startsWith("$CI_REGISTRY_IMAGE/ci-")) continue;
      expect(waits(name), `${name} can start before ci_images is done`).toBe(true);
    }
  });

  it("builds a version the registry lacks, and never one it holds", () => {
    const script = read("scripts/ci/images.sh");
    expect(script).toMatch(/docker manifest inspect "\$ref"/);
    // Without an attestation index, which this registry refuses (pipeline 7968).
    expect(script).toMatch(/docker build --pull --provenance=false --label "\$LABEL=\$recorded"/);
    expect(script).toMatch(/A version is never rebuilt/);
  });
});
