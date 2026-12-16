import { existsSync } from "node:fs";
import { relative } from "node:path";
import { assertSupportedNode } from "../node-version.js";
import { VENDORED_FONT_FILES, typstBinary } from "../../src/services/invoice/render/typst.js";

/**
 * `npm test`'s `pretest` hook (#733) — refuse to run the suite in a checkout
 * where the invoice renderer has never been vendored.
 *
 * `vendor/` is gitignored (`.gitignore:5`) and `scripts/vendor/renderer.mjs`
 * is what fills it. CI, the Dockerfile and `scripts/worktree/new.sh` each run
 * that line; `npm ci` does not, and a harness worktree runs none of them. In
 * such a checkout the suite reports **15 failures across three files**, all of
 * them `ENOENT` inside a font parser — a message that names a font path and
 * not its cause, in a wall of stack traces that reads like a regression in
 * whatever was edited last. It cost round 8's second lane an hour, and the
 * cheaper failure was never the lost hour: it is the reader who concludes the
 * suite is flaky here, because that is the last time those failures get read.
 *
 * **The message is the whole feature.** Everything else here is three
 * `existsSync` calls.
 *
 * A guard, deliberately, and not provisioning-on-demand: `renderer.mjs`
 * downloads ~40 MB and verifies it, and a test command that reaches the
 * network on its own is a worse surprise than the one being fixed. It also
 * checks the FILES rather than `vendor/`, because a half-extracted directory
 * is the case that produced the confusing failure in the first place.
 *
 * The paths come from `typst.ts` — the same values the renderer itself
 * resolves, `TYPST_VENDOR_BIN` included — so a checkout pointed at a
 * toolchain elsewhere passes, and moving the vendored files cannot leave this
 * guard testing an address nothing uses.
 */

// The runtime first (#754). `engine-strict` catches an install on the wrong
// major; it cannot catch a shell that changed Node afterwards, which is what
// actually happened. `npm test` is the other door into the suite, so it gets
// the same refusal as the gate.
assertSupportedNode();

const REPO_ROOT = new URL("../..", import.meta.url).pathname;
const show = (path: string): string => relative(REPO_ROOT, path) || path;

const required = [typstBinary(), ...VENDORED_FONT_FILES];
const missing = required.filter((path) => !existsSync(path));

if (missing.length > 0) {
  const lines = [
    "",
    "  The invoice renderer is not vendored in this checkout, so the test suite was not run.",
    "",
    "  missing:",
    ...missing.map((path) => `    ${show(path)}`),
    "",
    "  Run this once, here — about a minute, and it verifies every download against a",
    "  pinned sha256:",
    "",
    "      node scripts/vendor/renderer.mjs",
    "",
    "  Without those files 15 tests across three files fail with ENOENT inside a font",
    "  parser, naming a font path rather than this cause. `vendor/` is gitignored and",
    "  `npm ci` does not fill it; CI, the Dockerfile and scripts/worktree/new.sh each",
    "  run the line above, and a worktree made by anything else runs none of them.",
    "",
  ];
  console.error(lines.join("\n"));
  process.exit(1);
}
