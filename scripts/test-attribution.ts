import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { ATTRIBUTION_LOG, type AttributionLine } from "../test/setup/attribution.js";

/**
 * Answer "which worker ran the file that failed, and what shared its database"
 * (#761 AC 3).
 *
 *   npx tsx scripts/test-attribution.ts                  # summary + collisions
 *   npx tsx scripts/test-attribution.ts <file-fragment>  # who ran this file
 *
 * ## What this is for
 *
 * The suite has failed twice with tests that pass in isolation, and both times
 * the investigation stalled at the same place: the output names the assertion
 * and says nothing about the process behind it. Three hypotheses were tested
 * and eliminated by reasoning, which is slower than reading a record and less
 * convincing than one.
 *
 * ## The collision check is the point
 *
 * Every other line here is convenience. The check that matters is **two PIDs
 * holding one slot with overlapping windows**, because a slot IS a database and
 * a Redis index: two processes inside one means they truncate each other's
 * tables mid-file, which produces foreign-key violations somewhere else
 * entirely and looks exactly like a flake.
 *
 * With `isolate: true` Vitest may hand one slot to a series of processes, so a
 * slot legitimately sees many PIDs over a run. What is never legitimate is two
 * of them being inside it at the SAME MOMENT — hence windows, not counts.
 */

export interface Window {
  pid: number;
  slot: number;
  database: string;
  file: string;
  from: number;
  to: number;
}

function load(): AttributionLine[] {
  try {
    return readFileSync(ATTRIBUTION_LOG, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AttributionLine);
  } catch {
    console.error(
      `No attribution log at ${ATTRIBUTION_LOG}.\n` +
        `It is written by test/setup/attribution-hooks.ts on every run — run the suite first.`,
    );
    process.exit(1);
  }
}

/** Pair each `start` with its `end`; a file still open at the end of the run is left open. */
export function windows(lines: AttributionLine[]): Window[] {
  const open = new Map<string, AttributionLine>();
  const out: Window[] = [];
  for (const line of lines) {
    const key = `${line.pid}:${line.file}`;
    if (line.event === "start") open.set(key, line);
    else {
      const started = open.get(key);
      if (!started) continue;
      open.delete(key);
      out.push({
        pid: line.pid,
        slot: line.slot,
        database: line.database,
        file: line.file,
        from: Date.parse(started.at),
        to: Date.parse(line.at),
      });
    }
  }
  // A run killed mid-file leaves a start with no end. Treat it as open-ended
  // rather than dropping it: the file that never finished is often the one that
  // matters, and dropping it would hide exactly the case worth seeing.
  for (const started of open.values()) {
    out.push({
      pid: started.pid,
      slot: started.slot,
      database: started.database,
      file: started.file,
      from: Date.parse(started.at),
      to: Number.POSITIVE_INFINITY,
    });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Two windows on one slot, held by different processes, that were open together. */
export function collisions(all: Window[]): [Window, Window][] {
  const found: [Window, Window][] = [];
  const bySlot = new Map<number, Window[]>();
  for (const w of all) bySlot.set(w.slot, [...(bySlot.get(w.slot) ?? []), w]);
  for (const group of bySlot.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i]!;
        const b = group[j]!;
        if (a.pid === b.pid) continue;
        if (a.from < b.to && b.from < a.to) found.push([a, b]);
      }
    }
  }
  return found;
}

const short = (file: string) => relative(process.cwd(), file);
// Importing this module must not run the CLI — `attribution-analyser.test.ts`
// exercises `windows()` and `collisions()` directly, and a top-level `load()`
// would make that import fail on a machine that has never run the suite.
const RUN_AS_CLI = process.argv[1]?.endsWith("test-attribution.ts") === true;
const lines = RUN_AS_CLI ? load() : [];
const all = windows(lines);
const query = RUN_AS_CLI ? process.argv[2] : undefined;

if (query) {
  const hits = all.filter((w) => w.file.includes(query));
  if (hits.length === 0) console.log(`No file matching "${query}" in this run.`);
  for (const w of hits) {
    const overlapping = all.filter(
      (o) => o !== w && o.slot === w.slot && o.from < w.to && w.from < o.to,
    );
    console.log(`${short(w.file)}\n  slot ${w.slot} · pid ${w.pid} · db ${w.database}`);
    console.log(`  ran ${new Date(w.from).toISOString()} → ${new Date(w.to).toISOString()}`);
    if (overlapping.length > 0) {
      console.log(`  🔴 SHARED ITS DATABASE with:`);
      for (const o of overlapping) console.log(`     pid ${o.pid} running ${short(o.file)}`);
    }
  }
} else {
  const bySlot = new Map<number, { files: number; pids: Set<number>; database: string }>();
  for (const w of all) {
    const seen = bySlot.get(w.slot) ?? { files: 0, pids: new Set<number>(), database: w.database };
    seen.files += 1;
    seen.pids.add(w.pid);
    bySlot.set(w.slot, seen);
  }
  console.log(`${all.length} test files across ${bySlot.size} slot(s) — ${ATTRIBUTION_LOG}\n`);
  for (const [slot, seen] of [...bySlot].sort((a, b) => a[0] - b[0])) {
    console.log(
      `  slot ${slot}  ${String(seen.files).padStart(4)} files  ${seen.pids.size} process(es)  ${seen.database}`,
    );
  }
}

const clashes = RUN_AS_CLI ? collisions(all) : [];
if (!RUN_AS_CLI) {
  // imported for its helpers
} else if (clashes.length === 0) {
  console.log(`\n✓ no slot was held by two processes at once.`);
} else {
  console.log(
    `\n🔴 ${clashes.length} COLLISION(S) — two processes inside one slot, one database:\n`,
  );
  for (const [a, b] of clashes.slice(0, 20)) {
    console.log(`  slot ${a.slot} (${a.database})`);
    console.log(`    pid ${a.pid}  ${short(a.file)}`);
    console.log(`    pid ${b.pid}  ${short(b.file)}`);
  }
  process.exitCode = 1;
}
