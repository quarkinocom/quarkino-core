import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * 🔒 A module a test imports must not authenticate on import (#1064).
 *
 * `gl.mjs` resolved its token at module scope, so importing anything that touched GitLab
 * performed an authentication. On a CI image with no `glab` binary and no GitLab token,
 * the two unit tests that import these scripts for their PURE functions threw
 * `spawnSync glab ENOENT` while the module graph was built — collecting zero tests each —
 * and the gate exited 1 on every branch in the round for five days. Six and a half
 * thousand passing tests behind a red badge nobody could act on is the same as having no
 * pipeline: a genuine intermittent failure in the Stripe webhook suite sat inside that red
 * the whole time, on two different lanes' branches, and nobody looked.
 *
 * Import-time work is part of a module's interface, not an implementation detail, and it
 * fails somewhere other than where it was written.
 *
 * ## Why this checks the imported set rather than every file
 *
 * `build-index.mjs`, `sync-taxonomy.mjs` and `create-backlog-issues.mjs` do their whole
 * job in top-level `await` — importing them IS running them, and they are executed, never
 * imported. Requiring those to import without credentials would be requiring a program not
 * to be a program. The property that matters is narrower and self-maintaining: whatever a
 * test imports must be importable. Add a test that imports a script and this covers it.
 */
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCRIPTS = join(ROOT, "scripts/gitlab/");
/**
 * The scaffold tests' scratch output, written and deleted by
 * `make-definition.test.ts` while this walk runs — not source, and reading it
 * races that test (ENOENT). See `province-retired.test.ts`.
 */
const SCRATCH = join(ROOT, "test/tmp");

/**
 * The `scripts/gitlab/*.mjs` a source file IMPORTS — static, namespace or dynamic.
 *
 * 🔴 A SPECIFIER, not a mention. The first version matched the path anywhere in
 * the text, and #802's tracker-parity test tells its reader to run
 * `create-issues.mjs` and `build-index.mjs` by their full paths in a failure
 * message. The scan read that sentence as two imports and executed both —
 * scripts that do their whole job at top level, which is exactly what the
 * header below says this must never ask of them. A guard that reads prose as
 * code is the shape `withoutComments` exists for; here the prose was a string.
 */
function gitlabImportsIn(source: string): string[] {
  const SPECIFIER =
    /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(["'`])[^"'`]*scripts\/gitlab\/([a-z0-9-]+\.mjs)\1/gm;
  return [...source.matchAll(SPECIFIER)].map((match) => match[2]!);
}

/** Every `scripts/gitlab/*.mjs` specifier that any file under `test/` imports. */
function importedByTests(): string[] {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (p !== SCRATCH) walk(p);
      } else if (/\.(ts|mts|mjs)$/.test(e.name)) {
        for (const name of gitlabImportsIn(readFileSync(p, "utf8"))) found.add(name);
      }
    }
  };
  walk(join(ROOT, "test"));
  return [...found].sort();
}

describe("🔒 scripts/gitlab modules imported by tests need no credentials", () => {
  const modules = importedByTests();

  it("reads an import as an import, and a sentence naming a script as neither", () => {
    const source = [
      'import * as status from "../../scripts/gitlab/issue-status.mjs";',
      'import { audit } from "../../scripts/gitlab/closes-audit.mjs";',
      'const lazy = await import("../../scripts/gitlab/gl.mjs");',
      'import "../../scripts/gitlab/side-effect.mjs";',
      '"run `node scripts/gitlab/build-index.mjs` to regenerate the mirror"',
      "// see scripts/gitlab/create-issues.mjs",
    ].join("\n");
    expect(gitlabImportsIn(source)).toEqual([
      "issue-status.mjs",
      "closes-audit.mjs",
      "gl.mjs",
      "side-effect.mjs",
    ]);
  });

  // The scan proving itself: if it matched nothing, every case below would vacuously pass.
  it("finds the modules it claims to check", () => {
    expect(modules, "no scripts/gitlab module is imported by any test").not.toHaveLength(0);
    expect(modules).toContain("closes-audit.mjs");
    expect(modules).toContain("issue-status.mjs");
  });

  it.each(modules)("%s imports with no GitLab token and no glab on PATH", (name) => {
    // An EMPTY directory as PATH. A plausible-looking one is how this check passes for the
    // wrong reason: `glab` lives in /usr/bin on a developer machine, so `PATH=/usr/bin:/bin`
    // removes nothing and the import succeeds because the credential was still reachable.
    const emptyDir = mkdtempSync(join(tmpdir(), "no-path-"));
    try {
      let reachable = true;
      try {
        execFileSync("glab", ["--version"], { env: { PATH: emptyDir }, stdio: "ignore" });
      } catch {
        reachable = false;
      }
      expect(reachable, "control failed: glab is still reachable, so this proves nothing").toBe(
        false,
      );

      const env: NodeJS.ProcessEnv = { ...process.env, PATH: emptyDir };
      delete env.GITLAB_TOKEN;
      expect(() =>
        execFileSync(process.execPath, ["-e", `import(${JSON.stringify(join(SCRIPTS, name))})`], {
          env,
          stdio: "pipe",
        }),
      ).not.toThrow();
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
