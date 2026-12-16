#!/usr/bin/env node
// One-shot import rewriter for folder reorganizations (IDE "move file" semantics).
//
// Usage: node scripts/reorg-imports.mjs moves.json
//   moves.json = [["src/controllers/cart.controller.ts", "src/controllers/cart/cart.controller.ts"], ...]
//
// Run AFTER `git mv`-ing the files. It walks every .ts under src/, test/, prisma/,
// scripts/ and rewrites every relative import specifier (any quoted "./…" or
// "../…" ending in .js/.json) so it still resolves — whether the target moved,
// the importer moved, both, or neither. Resolution uses each importer's OLD
// location (from the move map), then recomputes the path relative to its NEW
// location pointing at the target's NEW location.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { resolve, dirname, relative, join } from "node:path";

const ROOT = process.cwd();
const moves = JSON.parse(readFileSync(process.argv[2], "utf8"));

// oldAbs(.ts) -> newAbs(.ts)  and  newAbs -> oldAbs
const moveMap = new Map();
const reverseMap = new Map();
for (const [oldRel, newRel] of moves) {
  const o = resolve(ROOT, oldRel);
  const n = resolve(ROOT, newRel);
  moveMap.set(o, n);
  reverseMap.set(n, o);
}

const DIRS = ["src", "test", "prisma", "scripts"];
const files = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "generated" || name === "node_modules") continue;
      walk(p);
    } else if (name.endsWith(".ts") || name.endsWith(".mjs")) {
      files.push(p);
    }
  }
}
for (const d of DIRS) {
  try {
    walk(resolve(ROOT, d));
  } catch {
    /* dir may not exist */
  }
}

// A quoted relative specifier ending in a real extension.
const SPEC_RE = /(['"])(\.\.?\/[^'"]+?\.(?:js|json))\1/g;

let changed = 0;
for (const currentAbs of files) {
  const oldImporter = reverseMap.get(currentAbs) ?? currentAbs;
  const oldDir = dirname(oldImporter);
  const newDir = dirname(currentAbs);
  const src = readFileSync(currentAbs, "utf8");

  const out = src.replace(SPEC_RE, (match, quote, spec) => {
    // Resolve the specifier against the importer's OLD directory.
    const ext = spec.endsWith(".json") ? ".json" : ".js";
    const targetOldAbsJs = resolve(oldDir, spec);
    const targetOldAbsTs = targetOldAbsJs.replace(/\.js$/, ".ts");
    // Follow the move map (target may have moved); .json targets don't move here.
    const targetNewAbs =
      ext === ".json" ? targetOldAbsJs : (moveMap.get(targetOldAbsTs) ?? targetOldAbsTs);

    let rel = relative(newDir, targetNewAbs);
    if (!rel.startsWith(".")) rel = "./" + rel;
    rel = rel.replace(/\\/g, "/").replace(/\.ts$/, ".js");
    return `${quote}${rel}${quote}`;
  });

  if (out !== src) {
    writeFileSync(currentAbs, out);
    changed += 1;
  }
}
console.log(`[reorg-imports] rewrote imports in ${changed} file(s)`);
