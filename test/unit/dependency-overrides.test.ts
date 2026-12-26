import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every `overrides` entry in `package.json` replaces a version its parent pins
 * exactly, with a patched one (`docs/supply-chain.md`, "Overrides").
 *
 * An override outlives its reason silently: npm applies it to whatever the
 * parent becomes, so one written for Prisma 7 would hold Prisma 8 to an old
 * `mysql2`. This fails when the parent moves, so the entry is read again then.
 */

const ROOT = join(import.meta.dirname, "../..");
const EXACT = /^\d+\.\d+\.\d+$/;

interface LockPackage {
  version?: string;
  dependencies?: Record<string, string>;
}
type Overrides = Record<string, string | Record<string, string>>;

const { overrides } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  overrides: Overrides;
};
const { packages } = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as {
  packages: Record<string, LockPackage>;
};

/** What each override should no longer be there for, or does not do. */
function overrideFindings(entries: Overrides, lock: Record<string, LockPackage>): string[] {
  const findings: string[] = [];
  for (const [parent, children] of Object.entries(entries)) {
    if (typeof children === "string") {
      findings.push(`${parent} is overridden for the whole tree; name the parent that pins it`);
      continue;
    }
    const manifest = lock[`node_modules/${parent}`];
    for (const [child, version] of Object.entries(children)) {
      const pinned = manifest?.dependencies?.[child];
      const installed = (
        lock[`node_modules/${parent}/node_modules/${child}`] ?? lock[`node_modules/${child}`]
      )?.version;
      if (!pinned) findings.push(`${parent} no longer depends on ${child}: drop the override`);
      else if (!EXACT.test(pinned))
        findings.push(`${parent} takes ${child} ${pinned}, a range: update the lock instead`);
      else if (pinned.localeCompare(version, "en", { numeric: true }) >= 0)
        findings.push(`${parent} pins ${child} ${pinned} itself: drop the override to ${version}`);
      else if (installed !== version)
        findings.push(`${parent} gets ${child} ${installed}, not the override's ${version}`);
    }
  }
  return findings;
}

describe("the overrides", () => {
  it("each lift an exact pin that is still older, and are what the lock installs", () => {
    expect(Object.keys(overrides).length).toBeGreaterThan(0);
    expect(overrideFindings(overrides, packages)).toEqual([]);
  });

  it("names an entry that is stale, too wide or not applied", () => {
    const lock = (pinned: string | undefined, installed: string): Record<string, LockPackage> => ({
      "node_modules/p": { version: "1.0.0", dependencies: pinned ? { c: pinned } : {} },
      "node_modules/c": { version: installed },
    });
    const entry = { p: { c: "3.27.0" } };
    expect(overrideFindings(entry, lock("3.24.4", "3.27.0"))).toEqual([]);
    expect(overrideFindings(entry, lock(undefined, "3.27.0"))).toEqual([
      "p no longer depends on c: drop the override",
    ]);
    expect(overrideFindings(entry, lock("^3.24.4", "3.27.0"))).toEqual([
      "p takes c ^3.24.4, a range: update the lock instead",
    ]);
    expect(overrideFindings(entry, lock("3.100.0", "3.27.0"))).toEqual([
      "p pins c 3.100.0 itself: drop the override to 3.27.0",
    ]);
    expect(overrideFindings(entry, lock("3.24.4", "3.24.4"))).toEqual([
      "p gets c 3.24.4, not the override's 3.27.0",
    ]);
    expect(overrideFindings({ c: "3.27.0" }, {})).toEqual([
      "c is overridden for the whole tree; name the parent that pins it",
    ]);
  });
});
