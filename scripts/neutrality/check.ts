import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { insideRepository, misplacedImages, scan } from "./lib.js";
import {
  DENYLIST,
  EXEMPTIONS,
  IMAGE_FILE,
  IMAGE_HOMES,
  PRIVATE_SOURCE,
  PRIVATE_TERMS_ENV,
} from "./policy.js";

/**
 * `npm run neutrality:check` — no client identity in the core (M69).
 *
 * Scans every TRACKED file (`git ls-files`, so `.env` and anything untracked is
 * never opened) for the terms in `policy.ts`, skipping binaries the way
 * `git grep -I` does and the paths D69.2 exempts, and refuses a tracked image
 * outside `IMAGE_HOMES` (#1275).
 *
 * Zero tolerance: ANY hit fails. It began as a ratchet over a baseline of 131
 * files; T69.7 deleted the baseline when it reached zero, and the code that read
 * it, so there is no flag that could bring one back.
 *
 *   npm run neutrality:check                   # the gate step
 *   npm run neutrality:check -- --explain      # also: what each exemption hid
 *   npm run neutrality:check -- --staged       # what this commit adds (the pre-commit hook)
 *
 * `--staged` reads the INDEX, not the working tree: the files a commit adds or
 * changes, as they will be committed (`git show :path`). A file staged with a
 * name and cleaned only in the working tree is still caught, and one cleaned
 * and staged is not blamed for what the working tree still holds.
 */
const started = performance.now();
const argv = process.argv.slice(2);
const EXPLAIN = argv.includes("--explain");
const STAGED = argv.includes("--staged");
const unknown = argv.filter((arg) => arg !== "--explain" && arg !== "--staged");
if (unknown.length > 0) {
  // Refused, not ignored: a caller still passing `--update-baseline` expects a
  // ratchet, and a check that quietly ran without one would answer a question
  // it was not asked.
  console.error(
    `neutrality: unknown argument ${unknown.join(" ")} — the flags are --explain and --staged.`,
  );
  process.exit(2);
}

if (PRIVATE_SOURCE === "none") {
  // Not a failure: a public checkout has no private file, and a repository
  // that supplies the terms as a secret sets the variable.
  console.log(
    `neutrality: private terms not loaded (no scripts/neutrality/private-terms.ts, no ${PRIVATE_TERMS_ENV}); ` +
      `checking the ${DENYLIST.length} public terms only.`,
  );
}

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();

const MAX_BUFFER = 64 * 1024 * 1024;
const gitText = (args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: MAX_BUFFER });

/**
 * What a commit adds or changes, from the index, with each entry's new mode. A
 * symlink (120000) or a submodule (160000) is left out, as the tree scan never
 * follows a link.
 */
function stagedFiles(): string[] {
  const fields = gitText(["diff", "--cached", "--raw", "-z", "--diff-filter=ACMR"])
    .split("\0")
    .filter(Boolean);
  const out: string[] = [];
  // `-z --raw`: a header (":old new oldsha newsha status") then its path(s); a
  // copy or a rename carries two paths, and the second is the one committed.
  for (let i = 0; i < fields.length;) {
    const header = fields[i]!.split(" ");
    const status = header[4] ?? "";
    const twoPaths = status.startsWith("R") || status.startsWith("C");
    const path = fields[twoPaths ? i + 2 : i + 1]!;
    i += twoPaths ? 3 : 2;
    const mode = header[1];
    if (mode !== "120000" && mode !== "160000") out.push(path);
  }
  return out;
}

const tracked = STAGED ? stagedFiles() : gitText(["ls-files", "-z"]).split("\0").filter(Boolean);

function readStaged(path: string): Buffer | null {
  try {
    return execFileSync("git", ["show", `:${path}`], { cwd: root, maxBuffer: MAX_BUFFER });
  } catch {
    return null;
  }
}

function readTree(path: string): Buffer | null {
  const absolute = insideRepository(root, path);
  if (absolute === null) return null;
  try {
    // A symlink is never followed: it could point anywhere on the machine.
    if (!lstatSync(absolute).isFile()) return null;
    return readFileSync(absolute);
  } catch {
    return null; // deleted in the working tree but still in the index
  }
}

const images = misplacedImages(tracked, IMAGE_FILE, IMAGE_HOMES);
if (images.length > 0) {
  console.error(
    "neutrality: an image outside the places one may live — a picture cannot be scanned for a " +
      "client's name, so where it sits is the rule (#1275). An instance uploads its own logo; " +
      "a test image goes under `test/fixtures/` (scripts/neutrality/policy.ts, IMAGE_HOMES):\n",
  );
  for (const path of images) console.error(`    ${path}`);
  process.exit(1);
}

const result = scan(tracked, STAGED ? readStaged : readTree, DENYLIST, EXEMPTIONS, {
  countSuppressed: EXPLAIN,
});
const seconds = ((performance.now() - started) / 1000).toFixed(2);

if (EXPLAIN) {
  console.log("neutrality: what each exemption (D69.2) hid —");
  for (const exemption of EXEMPTIONS) {
    const hidden = result.suppressed.get(exemption) ?? 0;
    console.log(`  ${String(hidden).padStart(5)}  ${exemption.path}  — ${exemption.reason}`);
  }
  console.log("");
}

if (result.hits.length === 0) {
  console.log(
    `neutrality: ${tracked.length} ${STAGED ? "staged" : "tracked"} files, ${result.filesRead} ` +
      `read, no client identity anywhere outside the ${EXEMPTIONS.length} exemptions. ${seconds}s`,
  );
  process.exit(0);
}

console.error(
  `neutrality: client identity where there must be none — scripts/neutrality/policy.ts says ` +
    `what each term is and why it may not appear. ${seconds}s\n`,
);
for (const hit of result.hits) {
  console.error(`    ${hit.path}:${hit.line}  [${hit.term}]  ${hit.excerpt}`);
}
process.exit(1);
