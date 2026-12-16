import { execFileSync } from "node:child_process";

/**
 * The files git tracks AND the checkout carries (#1462).
 *
 * `git ls-files` lists the index, and in a sparse checkout the index still
 * names every path the checkout leaves out, marked skip-worktree. A test that
 * lists files and then reads each fails with ENOENT on a path the checkout
 * never had, which is what a project's checkout is (it leaves out the core
 * team's own files).
 *
 * The filter is the skip-worktree bit, `git ls-files -t` tag `S`, and not
 * `existsSync`: a file that is tracked, wanted, and missing from the disk is a
 * defect, and the read that follows must fail on it and not skip it silently.
 */

/** The tracked paths in `git ls-files -t -z` output, without the skip-worktree ones. */
export function presentInCheckout(output: string): string[] {
  const paths: string[] = [];
  for (const entry of output.split("\0")) {
    if (entry === "") continue;
    // "<tag> <path>"; `H` is cached, `S` is skip-worktree.
    const tag = entry.slice(0, 1);
    if (entry[1] !== " ") throw new Error(`unexpected \`git ls-files -t\` entry: ${entry}`);
    if (tag === "S") continue;
    paths.push(entry.slice(2));
  }
  return paths;
}

/**
 * Tracked files under `pathspec` (default: all), relative to `cwd`, that the
 * checkout carries.
 */
export function trackedFiles(
  pathspec: readonly string[] = [],
  cwd: string = process.cwd(),
): string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "-t", "-z", ...(pathspec.length > 0 ? ["--", ...pathspec] : [])],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return presentInCheckout(out);
}
