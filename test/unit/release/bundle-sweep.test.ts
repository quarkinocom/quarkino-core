import { describe, expect, it } from "vitest";
import {
  isBundleProject,
  STACK_STALE_AFTER_SECONDS,
  staleProjects,
  staleTags,
  tagTime,
} from "../../../scripts/ci/bundle-test.js";

/**
 * What the bundle jobs' sweep takes off the shared daemon, and what it leaves
 * (#1299). A job stopped at its timeout skips its clean-up; five of them
 * filled the runner's disk. The sweep removes by name and by age, on a daemon
 * other projects use, so the rule that decides is pinned here: only this
 * driver's projects, and only ones no job can still be running.
 */

const NOW = 1_800_000_000;
const HOUR = 3600;
const container = (project: string, ageSeconds: number, id = `${project}-${ageSeconds}`) => ({
  id,
  project,
  createdAt: NOW - ageSeconds,
});

describe("a bundle job's Compose project", () => {
  it("is qc-<job id> or qc-p<pipeline id>, and nothing else", () => {
    for (const ours of ["qc-40413", "qc-p7929"]) expect(isBundleProject(ours), ours).toBe(true);
    for (const other of [
      "qc",
      "qc-",
      "qc-stage",
      "qc-wt1",
      "qc-p",
      "aqc-1",
      "qc-12-x",
      "QC-12",
      "",
    ]) {
      expect(isBundleProject(other), other).toBe(false);
    }
  });
});

describe("the stacks the sweep takes down", () => {
  it("are this driver's projects whose every container is older than two hours", () => {
    expect(
      staleProjects(
        [
          container("qc-40413", 5 * HOUR, "api"),
          container("qc-40413", 5 * HOUR - 60, "db"),
          container("qc-p7919", 9 * HOUR),
        ],
        NOW,
      ),
    ).toEqual(["qc-40413", "qc-p7919"]);
  });

  it("leaves a project with one container a job could still be running", () => {
    expect(
      staleProjects(
        [container("qc-40490", 5 * HOUR, "db"), container("qc-40490", 10 * 60, "api")],
        NOW,
      ),
    ).toEqual([]);
    // At the bound itself: a job's timeout is 40 minutes, and two hours is not yet over.
    expect(staleProjects([container("qc-1", STACK_STALE_AFTER_SECONDS)], NOW)).toEqual([]);
    expect(staleProjects([container("qc-1", STACK_STALE_AFTER_SECONDS + 1)], NOW)).toEqual([
      "qc-1",
    ]);
  });

  it("leaves every other project on the daemon, however old", () => {
    expect(
      staleProjects(
        [
          container("another-team", 400 * HOUR),
          container("qc-stage", 400 * HOUR),
          container("runner-cache", 400 * HOUR),
        ],
        NOW,
      ),
    ).toEqual([]);
  });
});

describe("the tags the sweep removes", () => {
  const tagged = (tag: string, ageSeconds: number) => ({ tag, taggedAt: NOW - ageSeconds });

  it("are a job's current and previous, tagged more than two hours ago", () => {
    expect(
      staleTags(
        [
          tagged("qc-40413:current", 5 * HOUR),
          tagged("qc-40413:previous", 5 * HOUR),
          tagged("qc-p7929:current", 10 * 60),
        ],
        NOW,
      ),
    ).toEqual(["qc-40413:current", "qc-40413:previous"]);
  });

  it("leaves any other repository and any other tag name", () => {
    expect(
      staleTags(
        [
          tagged("postgres:18-alpine", 900 * HOUR),
          tagged("registry.example/quarkino/core:1.0.0", 900 * HOUR),
          tagged("qc-40413:latest", 900 * HOUR),
          tagged("qc-stage:current", 900 * HOUR),
        ],
        NOW,
      ),
    ).toEqual([]);
  });
});

describe("the time a tag was put on", () => {
  it("is read from the daemon's form, with its offset", () => {
    const utc = Math.floor(Date.UTC(2026, 9, 5, 21, 3, 35) / 1000);
    expect(tagTime("2026-10-05 21:03:35.123456789 +0000 UTC")).toBe(utc);
    expect(tagTime("2026-10-06 00:33:35.1 +0330 +0330\n")).toBe(utc);
  });

  it("is not a number for an image never tagged, so the tag is not judged stale", () => {
    expect(tagTime("")).toBeNaN();
    expect(tagTime("0001-01-01 00:00:00 UTC")).toBeNaN();
    expect(staleTags([{ tag: "qc-1:current", taggedAt: Number.NaN }], NOW)).toEqual([]);
  });
});
