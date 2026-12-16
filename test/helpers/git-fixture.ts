import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * A throwaway git repository with a local bare remote, for tests that need
 * real commits, tags and ranges (M74 T74.2, T74.3): nothing reaches GitLab.
 * The environment is only what git needs, so a CI variable of the pipeline
 * running the suite cannot leak into what is under test.
 */

const REPO = join(import.meta.dirname, "../..");
export const GIT_ENV = { PATH: process.env.PATH!, HOME: process.env.HOME!, LANG: "C" };
const IDENTITY = ["-c", "user.name=Release Test", "-c", "user.email=release@test.invalid"];

const roots: string[] = [];

/** Remove every fixture made so far; call it from `afterAll`. */
export function removeGitFixtures(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

export interface GitFixture {
  root: string;
  work: string;
  /** The bare remote, as a URL: a notes generator parses it, and a shallow clone needs one. */
  remote: string;
  git: (...args: string[]) => string;
  commit: (message: string) => string;
  /** Write `files` (a null deletes) and commit them. */
  change: (message: string, files: Record<string, string | null>) => string;
  push: () => void;
}

function wrap(root: string, work: string, remote: string): GitFixture {
  const git = (...args: string[]) =>
    execFileSync("git", [...IDENTITY, ...args], { cwd: work, env: GIT_ENV, encoding: "utf8" });
  const head = () => git("rev-parse", "HEAD").trim();
  return {
    root,
    work,
    remote,
    git,
    commit: (message) => {
      git("commit", "-q", "--allow-empty", "-m", message);
      return head();
    },
    change: (message, files) => {
      for (const [path, content] of Object.entries(files)) {
        const file = join(work, path);
        if (content === null) {
          git("rm", "-q", path);
        } else {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, content);
          git("add", path);
        }
      }
      git("commit", "-q", "--allow-empty", "-m", message);
      return head();
    },
    push: () => {
      git("push", "-q", "origin", "--all");
      git("push", "-q", "origin", "--tags");
    },
  };
}

/** A new repository on `main`, with `origin` a bare remote whose HEAD is `main`. */
export function gitFixture(): GitFixture {
  mkdirSync(join(REPO, "test/tmp"), { recursive: true });
  const root = mkdtempSync(join(REPO, "test/tmp/git-"));
  roots.push(root);
  const bare = join(root, "remote.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  const remote = pathToFileURL(bare).href;
  const fixture = wrap(root, work, remote);
  fixture.git("remote", "add", "origin", remote);
  return fixture;
}

/** A clone of `from`'s remote, `depth` commits deep, as a merge request pipeline makes one. */
export function shallowClone(from: GitFixture, depth: number, branch = "main"): GitFixture {
  const work = join(from.root, `clone-${depth}`);
  execFileSync("git", ["clone", "-q", "--depth", String(depth), "-b", branch, from.remote, work], {
    env: GIT_ENV,
  });
  return wrap(from.root, work, from.remote);
}
