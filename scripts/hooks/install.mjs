// Points git at the repository's hooks (M69 IDEA-69.1, #1157). Run by
// `npm install` through `prepare`, so it must never fail an install:
//
// - no `.git` (a Docker build, a tarball) or `CI` set → nothing to do;
// - `core.hooksPath` already names a DIFFERENT directory → left alone, with a
//   note, because that is a developer's own choice;
// - otherwise it is set to `.githooks`.
//
// Plain Node with no imports beyond the standard library: it runs before the
// dependencies it would otherwise need are installed.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const HOOKS = ".githooks";
const root = process.cwd();

function git(args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

if (process.env.CI || !existsSync(join(root, ".git"))) process.exit(0);

const current = git(["config", "--get", "core.hooksPath"]);
if (current && current !== HOOKS) {
  console.log(
    `[hooks] core.hooksPath is ${current}; leaving it. Add ${HOOKS}/pre-commit to it by hand.`,
  );
  process.exit(0);
}
if (current !== HOOKS && git(["config", "core.hooksPath", HOOKS]) === null) {
  console.log("[hooks] could not set core.hooksPath; the pre-commit check is not installed.");
}
