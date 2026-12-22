import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A script that builds the app describes EVERY module, whatever the shell's
 * `QUARKINO_MODULES` says (M70 T70.4 AC7). The generators write the published
 * contract — `openapi.json`, the collection, the bundle map — and one built
 * from a content-only app would silently lose every commerce path.
 */

const REPO = resolve(import.meta.dirname, "../..");

function scripts(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return scripts(path);
    return /\.(ts|mts|mjs)$/.test(name) ? [path] : [];
  });
}

/**
 * The scripts that build an app of a NAMED selection, each with the call it
 * makes and why. Never the shell's: the second case below holds that none of
 * them reads `QUARKINO_MODULES`.
 */
const NAMED_SELECTION: Readonly<Record<string, { args: string; why: string }>> = {
  "scripts/project/openapi.ts": {
    args: "{ modules }",
    why:
      "a project's document is the instance's (M82 T82.3): the modules projects/project.json " +
      "names, or the default list an unset QUARKINO_MODULES means, read from the registry.",
  },
};

describe("scripts build every module", () => {
  const calls = scripts(resolve(REPO, "scripts")).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/buildApp\(([^)]*)\)/g)].map((m) => ({
      file: relative(REPO, file),
      // `storageRuntime: false` (#158) says the build reads no stored state,
      // which a generator run before any database exists needs; it changes
      // nothing about which modules are built, which is what this guards.
      args: m[1]!.trim().replace(/,\s*storageRuntime: false/, ""),
    })),
  );

  it('passes modules: "all" at every buildApp call under scripts/', () => {
    // The generators, the contract audit and the two benchmarks, at least.
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(
      calls.filter(
        (call) =>
          call.args !== '{ modules: "all" }' && NAMED_SELECTION[call.file]?.args !== call.args,
      ),
    ).toEqual([]);
  });

  it("builds a named selection only where it is listed, and never from the shell", () => {
    for (const [file, { args }] of Object.entries(NAMED_SELECTION)) {
      // A stale entry is no permission: the call it names is still there.
      expect(calls, file).toContainEqual({ file, args });
      expect(readFileSync(resolve(REPO, file), "utf8"), file).not.toMatch(
        /env(?:\.|\[["'])QUARKINO_MODULES|resolveModuleSelection\(/,
      );
    }
  });

  it("keeps openapi.json current when the shell says QUARKINO_MODULES=content", () => {
    const run = spawnSync(
      resolve(REPO, "node_modules/.bin/tsx"),
      [resolve(REPO, "scripts/gen-endpoint-inventory.ts"), "--check"],
      { cwd: REPO, encoding: "utf8", env: { ...process.env, QUARKINO_MODULES: "content" } },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Endpoint artifacts are up to date");
  }, 120_000);
});
