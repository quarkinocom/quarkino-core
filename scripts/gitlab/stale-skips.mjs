/**
 * @file scripts/gitlab/stale-skips.mjs
 * @description Report skipped tests whose issue is already closed.
 *
 *   node scripts/gitlab/stale-skips.mjs          # the stale ones
 *   node scripts/gitlab/stale-skips.mjs --all    # every skip, with its issue's state
 *
 * ## Why this is a script and not a `_meta` rule
 *
 * The repository's fail-closed registries live in `test/endpoint/_meta/` and run
 * inside the gate, which has no network. Whether an issue is closed is a fact
 * that lives in GitLab and nowhere in the tree, so the check belongs where the
 * other GitLab chores are and is run by a person at the end of a wave.
 *
 * ## What it is for, and the day it was written
 *
 * A scenario written the way it SHOULD behave and skipped against its issue is
 * this repository's standard way of recording a defect: better than weakening
 * the assertion, because the sentence survives and a reader can see what the
 * endpoint owes. It has one failure mode, and it is silent.
 *
 * > 🔴 **A test skipped against a CLOSED issue is a repair with no pin.** The
 * > defect is gone, the assertion that proves it is gone is sitting in the tree
 * > switched off, and nothing fails when it comes back.
 *
 * W7.13 (2026-09-18) swept for it and found **six**: five naming #867, which was
 * closed as `status::done`, and one naming #826. Three of the five were still
 * genuinely failing — so #867 was closed with three of its eleven named
 * endpoints unrepaired, and the evidence was in the repository the whole time,
 * switched off. The other three passed the moment they were switched on.
 *
 * That is the shape worth naming: **a skip is a claim about the code, and the
 * only thing that keeps the claim honest is running it.** The issue closing is
 * exactly when nobody re-reads it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { api, PROJECT } from "./gl.mjs";

const ROOT = new URL("../..", import.meta.url).pathname;
const TEST_ROOT = join(ROOT, "test");
const SKIP = /\b(?:it|test|describe)\.skip\s*\(/;
const ISSUE = /#(\d{3,4})\b/g;

/** Every `.ts` file under `test/`. */
function testFiles(dir = TEST_ROOT, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) testFiles(path, out);
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

/**
 * Each skipped block, with the issues named around it.
 *
 * 🔴 The window reaches BACKWARDS as well as forwards, and the first version of
 * this script did not. The convention here is a title naming the issue and a
 * comment saying what it measures today — but the comment is written ABOVE the
 * `it.skip` as often as inside it, and `role-endpoints.test.ts` has two skips
 * whose `#965` sits eight lines above the block. A forward-only window reported
 * them as *naming no issue at all*, which is the report saying "untracked" about
 * the best-documented pair in the file — and, much worse, never asking GitLab
 * whether #965 was closed. A sweep for silent staleness that is itself silently
 * blind is the joke that writes itself.
 */
function skippedBlocks() {
  const out = [];
  for (const file of testFiles()) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (!SKIP.test(line)) return;
      const window = lines.slice(Math.max(0, index - 10), index + 12).join("\n");
      const issues = [...new Set([...window.matchAll(ISSUE)].map((m) => m[1]))];
      out.push({
        file: relative(ROOT, file),
        line: index + 1,
        title: line.trim().slice(0, 120),
        issues,
      });
    });
  }
  return out;
}

const all = process.argv.includes("--all");
const blocks = skippedBlocks();
const states = new Map();
for (const id of new Set(blocks.flatMap((b) => b.issues))) {
  const issue = await api("GET", `projects/${PROJECT}/issues/${id}`);
  states.set(id, { state: issue.state, title: issue.title });
}

let stale = 0;
let unlinked = 0;
for (const block of blocks) {
  const closed = block.issues.filter((id) => states.get(id)?.state === "closed");
  if (block.issues.length === 0) unlinked += 1;
  if (closed.length === 0 && !all) continue;
  if (closed.length > 0) stale += 1;
  const marker = closed.length > 0 ? "🔴 STALE" : "  ok    ";
  console.log(`${marker} ${block.file}:${block.line}`);
  console.log(`         ${block.title}`);
  for (const id of block.issues) {
    const row = states.get(id);
    console.log(`         #${id} ${row?.state ?? "?"} — ${(row?.title ?? "").slice(0, 80)}`);
  }
}

console.log(
  `\n${blocks.length} skipped blocks · ${stale} naming a CLOSED issue · ${unlinked} naming no issue at all`,
);
if (stale > 0) {
  console.log(
    "\nA skip naming a closed issue is a repair with no pin. Switch it on: it either passes — and " +
      "the repair now has a test — or it fails, and the issue was closed early.",
  );
}
process.exit(stale > 0 ? 1 : 0);
