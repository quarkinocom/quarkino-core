import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Every job in `.gitlab-ci.yml` carries a tag a runner accepts.
 *
 * The project's one online runner (77) takes only jobs tagged `international`:
 * `run_untagged` is false, read from the API on 2026-09-29. An untagged job is
 * not refused, it waits in `pending` until it times out, and the pipeline
 * reads as slow rather than wrong. The M74 T74.2 `release` job was committed
 * without the tag and would have been a button that never started.
 */

const RUNNER_TAG = "international";
const KEYWORDS = new Set([
  "workflow",
  "stages",
  "default",
  "variables",
  "include",
  "image",
  "services",
  "cache",
  "before_script",
  "after_script",
]);

type Job = { tags?: string[]; extends?: string | string[] };
const CI = parse(readFileSync(join(import.meta.dirname, "../../.gitlab-ci.yml"), "utf8")) as Record<
  string,
  Job
>;

/** A job's tags, its own or the nearest template's it extends. */
function tagsOf(job: Job): string[] | undefined {
  if (job.tags) return job.tags;
  for (const parent of [job.extends ?? []].flat().reverse()) {
    const tags = tagsOf(CI[parent]!);
    if (tags) return tags;
  }
  return undefined;
}

describe("the CI jobs' runner tags", () => {
  const jobs = Object.keys(CI).filter((key) => !KEYWORDS.has(key) && !key.startsWith("."));

  it("finds the jobs it checks", () => {
    expect(jobs).toEqual(expect.arrayContaining(["test_job", "build_and_push_job", "release"]));
  });

  it.each(jobs)("%s runs on a runner tagged international", (name) => {
    expect(tagsOf(CI[name]!)).toContain(RUNNER_TAG);
  });
});
