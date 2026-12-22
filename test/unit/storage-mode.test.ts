import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { functionBlocks } from "../endpoint/_meta/function-blocks.js";
import {
  DEFAULT_STORAGE_MODE,
  resolveStorageMode,
  STORAGE_MODE_ENV,
} from "../../src/lib/storage/storage-mode.js";

/**
 * The upload mode — one decision, in one place, with no fallback (M60 T60.7
 * AC 3, AC 5).
 *
 * Scenario-first:
 *   SM1. the value is read, defaulted and REFUSED, and a typo does not quietly
 *        become the default.
 *   SM2. AC 3 — exactly one file in `src/` chooses a driver. A call site that
 *        branched on the mode would be a second place the answer is written,
 *        which is how the two shapes drift apart.
 *   SM3. 🔒 AC 5 — nothing catches a storage error and reaches for the other
 *        driver. This asserts the ABSENCE of code, which is the only way to
 *        assert it: a fallback is invisible until the day it is load-bearing.
 */

const SRC = join(import.meta.dirname, "../../src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

const FILES = sourceFiles(SRC).map((path) => ({
  path: path.slice(SRC.length + 1),
  source: readFileSync(path, "utf8"),
}));

describe("SM1 — reading the value", () => {
  it("defaults to direct when nothing is set", () => {
    expect(resolveStorageMode({})).toBe(DEFAULT_STORAGE_MODE);
    expect(resolveStorageMode({ [STORAGE_MODE_ENV]: "" })).toBe(DEFAULT_STORAGE_MODE);
  });

  it("reads both shapes", () => {
    expect(resolveStorageMode({ [STORAGE_MODE_ENV]: "in_process" })).toBe("in_process");
    expect(resolveStorageMode({ [STORAGE_MODE_ENV]: " direct " })).toBe("direct");
  });

  it("🔒 refuses an unrecognised value rather than defaulting", () => {
    // A typo that quietly meant `direct` is the same class of bug as the
    // fallback AC 5 forbids: the instance runs a shape nobody chose, and the
    // only symptom is where the bytes ended up.
    expect(() => resolveStorageMode({ [STORAGE_MODE_ENV]: "inprocess" })).toThrow(
      /must be "direct" or "in_process"/,
    );
  });
});

describe("SM2 — AC 3: the branch exists in exactly one place", () => {
  it("only one non-test source file constructs a driver", () => {
    const constructors = FILES.filter(
      ({ source }) =>
        /\bcreateLocalStorage\s*\(/.test(source) && /\bcreateS3Storage\s*\(/.test(source),
    ).map(({ path }) => path);
    expect(
      constructors,
      `files that choose between the drivers:\n  ${constructors.join("\n  ")}`,
    ).toEqual(["lib/storage/s3-storage.ts"]);
  });

  it("no file outside the storage layer reads the mode", () => {
    const readers = FILES.filter(({ source }) => source.includes("resolveStorageMode"))
      .map(({ path }) => path)
      .filter((path) => path !== "lib/storage/storage-mode.ts");
    // Since #158 the mode only SEEDS the active location (`envBaseLocation`).
    // The route that receives a local post asks the active location instead,
    // so a disk the stored configuration chose is writable whatever the
    // environment said at first boot.
    expect(readers.sort()).toEqual(["lib/storage/s3-storage.ts"]);
  });
});

describe("SM3 — 🔒 AC 5: there is no fallback", () => {
  /**
   * The accessor's own body, extracted rather than matched for.
   *
   * The first version of this test looked for a `catch (…)` containing
   * `createLocalStorage`, and a sabotage that wrote the fallback as a bare
   * `catch {` — the optional binding, which is what anybody actually types —
   * went straight through it. The guard was matching the shape of a fallback I
   * had imagined instead of the property being claimed.
   *
   * The property is simpler than any pattern for it: **the accessor does not
   * recover from anything.** No `try`, no `catch`, nowhere in it. A storage
   * failure has exactly one meaning here, and it is not "use the other one".
   */
  function accessorBody(): string {
    const source = readFileSync(join(SRC, "lib/storage/s3-storage.ts"), "utf8");
    // `driverFor` since #158: the one function that builds a driver for a
    // location name, which every accessor now goes through.
    const block = functionBlocks(source).find((fn) => fn.name === "driverFor");
    // Asserted, not assumed: a rename would otherwise make this test pass by
    // finding nothing, which is the failure mode of every derived guard.
    expect(block, "driverFor was not found in s3-storage.ts").toBeDefined();
    return block!.source;
  }

  it("the accessor recovers from nothing — no try, no catch", () => {
    const body = accessorBody();
    expect(/\btry\b/.test(body), `the driver accessor must not catch:\n${body}`).toBe(false);
    expect(/\bcatch\b/.test(body), `the driver accessor must not catch:\n${body}`).toBe(false);
  });

  it("the accessor does construct both drivers — the premise the rule above rests on", () => {
    // Without this, deleting the branch entirely would leave the no-catch
    // assertion vacuously true, and a guard that passes for an empty function
    // guards nothing.
    const body = accessorBody();
    expect(body).toContain("createLocalStorage");
    expect(body).toContain("createS3Storage");
  });

  it("no file anywhere answers a storage failure by building the other driver", () => {
    const offenders = FILES.filter(({ source }) => {
      if (!/\bcreateLocalStorage\s*\(/.test(source)) return false;
      // Bare `catch {` as well as `catch (e)` — the optional binding is the
      // form a sabotage used to walk through an earlier version of this.
      return /catch\s*(?:\([^)]*\))?\s*\{[^}]*createLocalStorage/s.test(source);
    }).map(({ path }) => path);
    expect(
      offenders,
      `a storage failure must never be answered by switching drivers — an instance that ` +
        `silently wrote to disk for a year is the failure this forbids:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });
});
