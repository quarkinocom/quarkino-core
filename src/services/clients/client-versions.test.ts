import { describe, expect, it } from "vitest";
import {
  compareClientVersions,
  parseClientId,
  parseClientVersion,
  parseClientVersions,
} from "./client-versions.js";

const v = (text: string) => {
  const parsed = parseClientVersion(text);
  if (!parsed) throw new Error(`${text} is not a version`);
  return parsed;
};
const older = (a: string, b: string) => compareClientVersions(v(a), v(b)) < 0;

describe("a client's version (M80 T80.12)", () => {
  it("is SemVer, and nothing looser", () => {
    for (const good of [
      "0.0.1",
      "1.4.0",
      "10.20.30",
      "1.4.0-beta.2",
      "1.4.0+12",
      "1.4.0-rc.1+b7",
    ]) {
      expect(parseClientVersion(good), good).not.toBeNull();
    }
    for (const bad of ["", "1", "1.4", "v1.4.0", "1.4.0.0", "01.4.0", "1.4.x", "latest", " "]) {
      expect(parseClientVersion(bad), bad).toBeNull();
    }
    expect(parseClientVersion(undefined)).toBeNull();
    expect(parseClientVersion(["1.4.0", "1.5.0"])).toBeNull();
    expect(parseClientVersion(`1.0.0+${"a".repeat(80)}`)).toBeNull();
  });

  it("orders by SemVer's precedence, numbers as numbers", () => {
    expect(older("1.4.0", "1.4.1")).toBe(true);
    expect(older("1.9.0", "1.10.0")).toBe(true);
    expect(older("2.0.0", "10.0.0")).toBe(true);
    expect(older("1.4.1", "1.4.0")).toBe(false);
    expect(compareClientVersions(v("1.4.0"), v("1.4.0"))).toBe(0);
  });

  it("ignores build metadata (AC5)", () => {
    expect(compareClientVersions(v("1.4.0+12"), v("1.4.0"))).toBe(0);
    expect(compareClientVersions(v("1.4.0+12"), v("1.4.0+99"))).toBe(0);
  });

  it("puts a pre-release before its release, and orders pre-releases among themselves", () => {
    expect(older("1.4.0-beta.1", "1.4.0")).toBe(true);
    expect(older("1.4.0", "1.4.0-beta.1")).toBe(false);
    expect(older("1.4.0-alpha", "1.4.0-beta")).toBe(true);
    expect(older("1.4.0-beta.2", "1.4.0-beta.10")).toBe(true);
    expect(older("1.4.0-beta", "1.4.0-beta.1")).toBe(true);
    expect(older("1.4.0-1", "1.4.0-alpha")).toBe(true);
  });
});

describe("a client's id", () => {
  it("is a short lower-case word, read without regard to case", () => {
    expect(parseClientId("android")).toBe("android");
    expect(parseClientId(" Android ")).toBe("android");
    expect(parseClientId("kiosk_2-b")).toBe("kiosk_2-b");
    for (const bad of ["", "-android", "and roid", "a".repeat(33), "andro!d", 7, undefined]) {
      expect(parseClientId(bad), String(bad)).toBeNull();
    }
  });
});

describe("the client_versions setting", () => {
  it("reads a line per client, with `-` where there is nothing", () => {
    const { policies, problems } = parseClientVersions(
      [
        "# installed apps",
        "android 1.2.0 1.4.0 https://example.test/app",
        "",
        "ios - 2.0.0 -",
        "kiosk 3.1.0",
      ].join("\n"),
    );
    expect(problems).toEqual([]);
    expect(Object.fromEntries(policies)).toEqual({
      android: {
        minimumVersion: "1.2.0",
        recommendedVersion: "1.4.0",
        storeUrl: "https://example.test/app",
      },
      ios: { minimumVersion: null, recommendedVersion: "2.0.0", storeUrl: null },
      kiosk: { minimumVersion: "3.1.0", recommendedVersion: null, storeUrl: null },
    });
  });

  it("names the line it cannot read, and takes no policy from it", () => {
    const { policies, problems } = parseClientVersions(
      [
        "android 1.2 1.4.0 https://example.test/app",
        "ios 1.0.0 two https://example.test/ios",
        "web 1.0.0 1.0.0 example.test",
        "Bad!Id 1.0.0",
        "tv 1.0.0 1.0.0 https://example.test/tv extra",
        "watch 1.0.0",
        "watch 2.0.0",
      ].join("\n"),
    );
    expect(problems.map((problem) => problem.line)).toEqual([1, 2, 3, 4, 5, 7]);
    // The one good line stands, and only the first of the two that name it.
    expect(Object.fromEntries(policies)).toEqual({
      watch: { minimumVersion: "1.0.0", recommendedVersion: null, storeUrl: null },
    });
  });

  it("is no policy at all when it is empty, or not text", () => {
    expect(parseClientVersions("").policies.size).toBe(0);
    expect(parseClientVersions(null).policies.size).toBe(0);
    expect(parseClientVersions(42).policies.size).toBe(0);
  });
});
