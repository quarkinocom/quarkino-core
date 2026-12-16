import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { presentInCheckout, trackedFiles } from "../helpers/tracked-files.js";

describe("presentInCheckout (#1462)", () => {
  it("drops skip-worktree entries and keeps cached ones, paths with spaces intact", () => {
    const out = "H a.ts\0S .claude/x.md\0H dir/with space.md\0S tools/y.ts\0";
    expect(presentInCheckout(out)).toEqual(["a.ts", "dir/with space.md"]);
  });

  it("reads nothing as nothing", () => {
    expect(presentInCheckout("")).toEqual([]);
  });

  it("refuses output that is not `-t` output, rather than reading it wrongly", () => {
    expect(() => presentInCheckout("plain/path.ts\0")).toThrow(/unexpected/);
  });
});

describe("trackedFiles, in a repository with a skip-worktree path (#1462)", () => {
  let repo = "";
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: repo,
      encoding: "utf8",
    });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "tracked-files-"));
    git("init", "-q");
    mkdirSync(join(repo, "team"));
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "team/notes.md"), "n");
    writeFileSync(join(repo, "src/a.ts"), "a");
    writeFileSync(join(repo, "src/b.ts"), "b");
    git("add", "-A");
    git("commit", "-q", "-m", "x");
    // The checkout leaves `team/` out: the index keeps it, flagged.
    git("sparse-checkout", "set", "--no-cone", "/*", "!/team/");
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("lists what the checkout carries and not what it leaves out", () => {
    expect(git("ls-files")).toContain("team/notes.md");
    expect(trackedFiles([], repo).sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("honours a pathspec", () => {
    expect(trackedFiles(["src/a.ts"], repo)).toEqual(["src/a.ts"]);
  });

  it("still lists a tracked file that is missing from the disk, so its read fails", () => {
    rmSync(join(repo, "src/b.ts"));
    expect(trackedFiles([], repo).sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });
});
