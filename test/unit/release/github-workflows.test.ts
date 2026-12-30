import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * When `.github/workflows/` runs, and in what order a release is made: read
 * from the files, so an edit that lets a release start by itself, or publish
 * an image its tests did not run, fails here and not on the release button.
 */

interface Step {
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  with?: Record<string, unknown>;
}
interface Job {
  needs?: string | string[];
  if?: string;
  env?: Record<string, string>;
  strategy?: { matrix: Record<string, unknown[]> };
  steps: Step[];
}
interface Workflow {
  on: Record<string, unknown>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: Record<string, Job>;
}

const workflow = (name: string) =>
  parse(
    readFileSync(join(import.meta.dirname, "../../../.github/workflows", name), "utf8"),
  ) as Workflow;
const needs = (job: Job) => [job.needs ?? []].flat();
const scripts = (job: Job) => job.steps.map((step) => step.run ?? "").join("\n");

describe("ci.yml", () => {
  const CI = workflow("ci.yml");

  it("runs for a pull request, in the merge queue and by hand, and on no push", () => {
    expect(Object.keys(CI.on).sort()).toEqual(["merge_group", "pull_request", "workflow_dispatch"]);
  });

  it("`gate`, the required check, stands for every shard, a failed or skipped one included", () => {
    const gate = CI.jobs.gate!;
    expect(needs(gate)).toEqual(["shard"]);
    // Without `always()` a red shard would skip this job, and a skipped required check passes.
    expect(gate.if).toContain("always()");
    expect(scripts(gate)).toBe('test "${{ needs.shard.result }}" = success');
  });

  it("the shards are told how many they are", () => {
    for (const name of ["shard", "tests"]) {
      const job = CI.jobs[name]!;
      expect(job.env?.CI_NODE_TOTAL, name).toBe(String(job.strategy!.matrix.shard!.length));
    }
  });
});

describe("release.yml", () => {
  const RELEASE = workflow("release.yml");
  const { version, image, bundle, publish, sign } = RELEASE.jobs as Record<string, Job>;

  it("starts by a person's hand alone, one at a time, and is never cut off halfway", () => {
    expect(Object.keys(RELEASE.on)).toEqual(["workflow_dispatch"]);
    expect(RELEASE.concurrency).toEqual({ group: "release", "cancel-in-progress": false });
  });

  it("holds a stable release back in its first job", () => {
    expect(scripts(version!)).toContain("scripts/release/stable-guard.ts");
  });

  it("installs, upgrades and rolls back the built digest before anything is published", () => {
    expect(needs(image!)).toEqual(["version"]);
    expect(needs(bundle!)).toEqual(["version", "image"]);
    expect(bundle!.strategy!.matrix.test).toEqual(["install", "upgrade", "rollback"]);
    expect(bundle!.env!.BUNDLE_TEST_CURRENT_IMAGE).toContain("@${{ needs.image.outputs.digest }}");
    expect(needs(publish!)).toContain("bundle");
    // …and each cleans up whatever happened.
    const cleanUp = bundle!.steps.find((step) => step.run?.includes("bundle-test.ts clean"));
    expect(cleanUp?.if).toBe("always()");
  });

  it("builds once: publish and sign take that digest, and build nothing", () => {
    for (const job of [publish!, sign!]) {
      expect(job.env!.DIGEST).toBe("${{ needs.image.outputs.digest }}");
      expect(scripts(job)).not.toMatch(/docker (buildx )?build/);
      expect(job.steps.some((step) => step.uses?.startsWith("docker/build-push-action"))).toBe(
        false,
      );
    }
    expect(scripts(publish!)).toContain("scripts/release/image.ts release-tags");
    expect(needs(sign!)).toContain("publish");
  });
});
