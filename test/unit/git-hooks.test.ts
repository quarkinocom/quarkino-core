import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The repository's git hooks (M69 IDEA-69.1, #1157): `.githooks/pre-commit`
 * runs `neutrality:check -- --staged`, and `scripts/hooks/install.mjs` — run by
 * `npm install` through `prepare` — points git at `.githooks`.
 *
 * The installer runs inside every install, so what it must never do is fail
 * one or overwrite a developer's own hook directory.
 */
const installer = resolve("scripts/hooks/install.mjs");

describe("the hook installer", () => {
  let dir: string;
  const install = (env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [installer], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, ...env },
    });
  const git = (...args: string[]) =>
    spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir },
    });
  const hooksPath = () => git("config", "--get", "core.hooksPath").stdout.trim();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hooks-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("does nothing, successfully, where there is no repository (a Docker build)", () => {
    const run = install();
    expect(run.status).toBe(0);
    expect(run.stdout + run.stderr).toBe("");
  });

  it("does nothing under CI", () => {
    git("init", "-q");
    expect(install({ CI: "true" }).status).toBe(0);
    expect(hooksPath()).toBe("");
  });

  it("points a repository at .githooks, and is idempotent", () => {
    git("init", "-q");
    expect(install().status).toBe(0);
    expect(hooksPath()).toBe(".githooks");
    expect(install().status).toBe(0);
    expect(hooksPath()).toBe(".githooks");
  });

  it("leaves a developer's own hooks directory alone, and says so", () => {
    git("init", "-q");
    git("config", "core.hooksPath", "my-hooks");
    const run = install();
    expect(run.status).toBe(0);
    expect(hooksPath()).toBe("my-hooks");
    expect(run.stdout).toContain("leaving it");
  });
});

describe("the pre-commit hook", () => {
  const hook = resolve(".githooks/pre-commit");

  it("is executable and runs the neutrality check over the staged files", () => {
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    expect(readFileSync(hook, "utf8")).toMatch(/npm run --silent neutrality:check -- --staged\s*$/);
  });

  it("stops with an instruction, not a stack trace, when no Node of the pinned major is found", () => {
    // A shell whose only `node` is 14 and which has no nvm: the hook must say
    // what to do rather than let npm fail inside tsx.
    const dir = mkdtempSync(join(tmpdir(), "hook-old-node-"));
    try {
      mkdirSync(join(dir, "bin"));
      const fakeNode = join(dir, "bin", "node");
      writeFileSync(
        fakeNode,
        '#!/bin/sh\ncase "$1" in --version) echo v14.21.3 ;; *) echo 14 ;; esac\n',
      );
      chmodSync(fakeNode, 0o755);
      writeFileSync(join(dir, ".nvmrc"), "24\n");
      const run = spawnSync("bash", [hook], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, HOME: dir, NVM_DIR: join(dir, "no-nvm") },
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("needs Node 24");
      expect(run.stderr).toContain("--no-verify");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is installed by `npm install`, through `prepare`", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.prepare).toBe("node scripts/hooks/install.mjs");
  });
});
