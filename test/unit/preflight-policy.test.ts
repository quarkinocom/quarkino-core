import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  judgeUpgrade,
  readReleasePolicy,
  RELEASE_POLICY_FILE,
  type ReleasePolicy,
} from "../../src/cli/preflight/policy.js";
import { compareReleases, formatRelease, parseRelease } from "../../src/version.js";
import { compareVersions, formatVersion, parseVersion } from "../../scripts/release/image.js";

/** Which upgrades a build allows (M74 T74.7; D-005 §4, §6, §7). */

const POLICY: ReleasePolicy = { minUpgradeFrom: "1.0.0", requiredStops: ["1.9"] };
const judge = (installed: string | null, target: string, unknown: string[] = []) =>
  judgeUpgrade({ installed, target, policy: POLICY, unknown });

describe("the release policy file", () => {
  const scratch = mkdtempSync(join(tmpdir(), "release-policy-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const file = (name: string, body: string) => {
    const path = join(scratch, name);
    writeFileSync(path, body);
    return path;
  };

  it("is the build's own, and reads", () => {
    const policy = readReleasePolicy(RELEASE_POLICY_FILE);
    expect(parseRelease(policy.minUpgradeFrom)).not.toBeNull();
    expect(Array.isArray(policy.requiredStops)).toBe(true);
  });

  it("lets one candidate upgrade to the next until the stable 1.0.0 raises the floor (docs/releasing.md)", () => {
    const policy = readReleasePolicy(RELEASE_POLICY_FILE);
    expect(policy.minUpgradeFrom).toBe("1.0.0-rc.1");
    expect(
      judgeUpgrade({ installed: "1.0.0-rc.1", target: "1.0.0-rc.2", policy, unknown: [] }).allowed,
    ).toBe(true);
    expect(
      judgeUpgrade({ installed: "1.0.0-rc.5", target: "1.0.0", policy, unknown: [] }).allowed,
    ).toBe(true);
    expect(judgeUpgrade({ installed: "1.0.0", target: "1.0.1", policy, unknown: [] }).allowed).toBe(
      true,
    );
  });

  it("is in the image: the target's policy decides (D-005 §4)", () => {
    expect(RELEASE_POLICY_FILE).toBe(join(import.meta.dirname, "../../release-policy.json"));
    const ignored = readFileSync(join(import.meta.dirname, "../../.dockerignore"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("!"));
    const excludes = (pattern: string) =>
      new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(
        "release-policy.json",
      );
    expect(ignored.filter(excludes)).toEqual([]);
  });

  it.each([
    ["not JSON", "{", "cannot be read"],
    ["no minUpgradeFrom", '{"requiredStops": []}', '"minUpgradeFrom" must be a release'],
    [
      "a development minimum",
      '{"minUpgradeFrom": "0.0.0-development", "requiredStops": []}',
      '"minUpgradeFrom"',
    ],
    [
      "a stop that is a version",
      '{"minUpgradeFrom": "1.0.0", "requiredStops": ["1.9.0"]}',
      '"requiredStops"',
    ],
    ["no stops", '{"minUpgradeFrom": "1.0.0"}', '"requiredStops"'],
  ])("refuses %s, naming the file and what is wrong", (name, body, words) => {
    const path = file(`${name}.json`, body);
    expect(() => readReleasePolicy(path)).toThrow(path);
    expect(() => readReleasePolicy(path)).toThrow(words);
  });
});

describe("an upgrade between releases", () => {
  it("refuses 1.2.0 to 2.1.0 past the stop 1.9, naming it (AC2)", () => {
    const verdict = judge("1.2.0", "2.1.0");
    expect(verdict).toMatchObject({ allowed: false, rule: "release" });
    expect(verdict.message).toBe("1.2.0 to 2.1.0 crosses the required stop 1.9");
    expect(verdict.allowed || verdict.fix).toBe(
      "upgrade to the newest 1.9 release first, then to 2.1.0",
    );
  });

  it.each([
    ["1.9.2", "2.1.0", true],
    ["1.9.0", "2.0.0", true],
    ["1.9.0-rc.1", "2.0.0", false],
    ["1.2.0", "1.9.4", true],
    ["1.2.0", "1.10.0", false],
    ["1.2.0", "1.8.7", true],
  ])("from %s to %s: allowed %s", (installed, target, allowed) => {
    expect(judge(installed, target).allowed).toBe(allowed);
  });

  it("refuses a downgrade (AC3), and allows the same release", () => {
    const verdict = judge("2.1.0", "2.0.3");
    expect(verdict).toMatchObject({ allowed: false, rule: "release" });
    expect(verdict.message).toBe(
      "this build is 2.0.3, older than the installed 2.1.0: a downgrade is refused",
    );
    // The way back that is not an upgrade: the older API on the newer schema (T74.9).
    expect(verdict).toMatchObject({
      fix: expect.stringMatching(/without upgrading, .* rollback mode \(D-005 §6\)$/),
    });
    expect(judge("2.1.0", "2.1.0-rc.4").allowed).toBe(false);
    expect(judge("2.1.0", "2.1.0")).toMatchObject({ allowed: true, rule: "release" });
  });

  it("allows the same release with a migration more, and leaves a migration it lacks to the migrations check (M82 T82.1)", () => {
    // Characterisation, for a project's build (D-009): every build of a fork
    // on one core release carries that release's version, and each adds the
    // project's migrations. The policy compares versions only: equal is "the
    // same release", allowed, and what the target has more is `pending`,
    // which this question is not asked. A database holding a migration the
    // build lacks is allowed HERE too, by the release rule: the refusal comes
    // from preflight's migrations check (`state.unknown`,
    // `src/cli/preflight/run.ts`), not from this function.
    expect(judge("2.0.0", "2.0.0")).toEqual({
      allowed: true,
      rule: "release",
      message: "installed 2.0.0, and this build is the same release",
    });
    expect(judge("2.0.0", "2.0.0", ["20990101000000_trial__from_a_newer_build"])).toMatchObject({
      allowed: true,
      rule: "release",
    });
  });
});

describe("a project's build, ordered by the core release it carries (M82 T82.6)", () => {
  it("upgrades across a satisfied stop, and is refused at a missed one, as the core is (AC2)", () => {
    expect(judge("1.9.4+trial.40", "2.1.0+trial.52")).toMatchObject({
      allowed: true,
      rule: "release",
    });
    const missed = judge("1.4.0+trial.10", "2.1.0+trial.52");
    expect(missed).toMatchObject({ allowed: false, rule: "release" });
    expect(missed.message).toBe("1.4.0+trial.10 to 2.1.0+trial.52 crosses the required stop 1.9");
    expect(judge("1.4.0", "2.1.0").allowed).toBe(false);
  });

  it("refuses an older core part as a downgrade, naming both versions (AC3)", () => {
    const verdict = judge("2.1.0+trial.52", "2.0.0+trial.60");
    expect(verdict).toMatchObject({ allowed: false, rule: "release" });
    expect(verdict.message).toBe(
      "this build is 2.0.0+trial.60, older than the installed 2.1.0+trial.52: a downgrade is refused",
    );
  });

  it("takes a newer build of the same core release, whose project migrations are pending (AC4)", () => {
    // T82.1's characterisation stands: equal by version, the migrations the
    // newer build has are applied as pending ones; one the database has and
    // the build has not is refused by the migrations check.
    expect(judge("2.0.0+trial.7", "2.0.0+trial.9")).toEqual({
      allowed: true,
      rule: "release",
      message:
        "installed 2.0.0+trial.7, and this build, 2.0.0+trial.9, carries the same core release",
    });
    expect(judge("2.0.0", "2.0.0+trial.1")).toMatchObject({ allowed: true, rule: "release" });
  });

  it("🔒 judges a version with metadata outside SemVer's alphabet as a development build, and says so (AC8)", () => {
    const verdict = judge("2.0.0+trial.7", "2.0.0+trial_9");
    expect(verdict).toMatchObject({ allowed: true, rule: "development" });
    expect(verdict.message).toMatch(/^this build, 2\.0\.0\+trial_9: a development build/);
  });

  it("refuses an instance older than minUpgradeFrom", () => {
    const verdict = judge("0.9.0", "1.2.0");
    expect(verdict).toMatchObject({ allowed: false, rule: "release" });
    expect(verdict.message).toBe(
      "1.2.0 upgrades from 1.0.0 or newer, and this instance is at 0.9.0",
    );
  });
});

describe("a development install or build (AC6, D-005 §7)", () => {
  it("is judged by its migration history, and says so", () => {
    expect(judge("0.0.0-development", "2.1.0")).toEqual({
      allowed: true,
      rule: "development",
      message:
        "installed version 0.0.0-development: a development install, checked by its migration " +
        "history: every migration the database has applied is in this build",
    });
    const refused = judge("0.0.0-development", "2.1.0", ["20990101000000_from_a_newer_build"]);
    expect(refused).toMatchObject({ allowed: false, rule: "development" });
    expect(refused.message).toContain("the database has applied 1 this build does not have");
  });

  it("ignores the stops and the minimum, which are about releases", () => {
    // 0.0.0-development would sort before 1.0.0, and be refused, if it were ordered.
    expect(judge("0.0.0-development", "1.2.0").allowed).toBe(true);
  });

  it("takes an instance with no recorded version, or a development target, the same way", () => {
    expect(judge(null, "1.2.0").message).toMatch(
      /^installed version \(none recorded\): a development install/,
    );
    expect(judge("2.1.0", "0.0.0-development")).toMatchObject({
      allowed: true,
      rule: "development",
    });
    expect(judge("2.1.0", "0.0.0-development", ["x"]).allowed).toBe(false);
  });
});

describe("the release order, here and in the release job", () => {
  const texts = [
    "1.0.0",
    "1.0.0-rc.1",
    "1.0.0-rc.10",
    "1.0.0-rc.2",
    "0.9.9",
    "1.10.0",
    "1.9.0",
    "v2.0.0",
    "2.0.0-rc.1",
    "2.0.0+trial.7",
    "2.0.0-rc.1+trial.2",
  ];
  const invalid = [
    "0.0.0-development",
    "1.2",
    "1.2.3-beta.1",
    "1.2.3.4",
    "latest",
    "",
    "2.0.0+trial_7",
    "2.0.0+",
  ];

  it("parses what the release job parses, and nothing else", () => {
    for (const text of [...texts, ...invalid]) {
      const here = parseRelease(text);
      const there = parseVersion(text);
      expect(here, text).toEqual(there);
      if (here) expect(formatRelease(here)).toBe(formatVersion(there!));
    }
  });

  it("orders them as the release job orders them, an rc before its release", () => {
    const sorted = (compare: (a: string, b: string) => number) => [...texts].sort(compare);
    const here = sorted((a, b) => compareReleases(parseRelease(a)!, parseRelease(b)!));
    expect(here).toEqual(sorted((a, b) => compareVersions(parseVersion(a)!, parseVersion(b)!)));
    expect(here).toEqual([
      "0.9.9",
      "1.0.0-rc.1",
      "1.0.0-rc.2",
      "1.0.0-rc.10",
      "1.0.0",
      "1.9.0",
      "1.10.0",
      "2.0.0-rc.1",
      // Equal to the release it carries (SemVer §10): the sort keeps them in
      // the order given.
      "2.0.0-rc.1+trial.2",
      "v2.0.0",
      "2.0.0+trial.7",
    ]);
  });
});
