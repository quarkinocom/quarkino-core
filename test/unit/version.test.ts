import { describe, expect, it } from "vitest";
import {
  compareReleases,
  corePart,
  formatRelease,
  parseRelease,
  releaseParts,
} from "../../src/version.js";

/**
 * A project's build carries the core release with build metadata (M82 T82.6,
 * D82.6): `2.0.0+trial.7`. SemVer §10: "Build metadata MUST be ignored when
 * determining version precedence", and its identifiers are `[0-9A-Za-z-]`.
 */

const release = (text: string) => parseRelease(text)!;

describe("a project's build version", () => {
  it("parses into the core part and the build, and writes back unchanged (AC1)", () => {
    expect(parseRelease("2.0.0+trial.7")).toEqual({
      major: 2,
      minor: 0,
      patch: 0,
      build: "trial.7",
    });
    expect(parseRelease("v2.0.0-rc.2+trial.1")).toEqual({
      major: 2,
      minor: 0,
      patch: 0,
      rc: 2,
      build: "trial.1",
    });
    for (const text of ["2.0.0+trial.7", "2.0.0-rc.2+trial.1", "1.0.0", "2.0.0-rc.1"]) {
      expect(formatRelease(release(text)), text).toBe(text);
    }
    expect(formatRelease(corePart(release("2.0.0-rc.2+trial.1")))).toBe("2.0.0-rc.2");
  });

  it.each([
    ["2.0.0+trial.7", "2.0.0", 0],
    ["2.0.0+trial.7", "2.0.0+trial.3", 0],
    ["2.0.0+trial.9", "2.0.0+other.900", 0],
    ["2.0.0-rc.2+trial.1", "2.0.0-rc.2", 0],
    ["2.0.0-rc.2+trial.1", "2.0.0", -1],
    ["2.0.0-rc.2+trial.1", "2.0.0-rc.1+trial.99", 1],
    ["2.1.0+trial.1", "2.0.9+trial.500", 1],
    ["1.9.4+trial.40", "2.0.0", -1],
  ])("orders %s against %s by the core part alone: %i (AC1)", (a, b, sign) => {
    expect(Math.sign(compareReleases(release(a), release(b)))).toBe(sign);
    expect(Math.sign(compareReleases(release(b), release(a)))).toBe(-sign || 0);
  });

  it.each([
    "2.0.0+trial_7",
    "2.0.0+trial.7!",
    "2.0.0+",
    "2.0.0+trial..7",
    "2.0.0+trial.7 ",
    "2.0.0+tri al",
    "2.0.0+trial/7",
  ])("🔒 is no release with metadata outside SemVer's alphabet: %s (AC8)", (text) => {
    expect(parseRelease(text)).toBeNull();
  });
});

describe("what /admin/system/info answers for a build (AC7)", () => {
  it("splits a project's build into the core it carries and its metadata", () => {
    expect(releaseParts("2.0.0+trial.42")).toEqual({ core: "2.0.0", build: "trial.42" });
    expect(releaseParts("2.0.0-rc.1+trial.3")).toEqual({ core: "2.0.0-rc.1", build: "trial.3" });
  });

  it("answers build null for the core's own release, and both null for a development build", () => {
    expect(releaseParts("2.0.0")).toEqual({ core: "2.0.0", build: null });
    expect(releaseParts("0.0.0-development")).toEqual({ core: null, build: null });
  });
});
