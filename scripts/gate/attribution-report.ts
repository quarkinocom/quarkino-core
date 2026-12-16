import { readFileSync } from "node:fs";
import { ATTRIBUTION_LOG, type AttributionLine } from "../../test/setup/attribution.js";

/**
 * Turn the per-file attribution log into the gate's failure report (#761 AC 3).
 *
 * AC 3 asks that "the gate reports which worker ran a failing file". Half of it
 * already existed: `test/setup/attribution-hooks.ts` appends a start and an end
 * line per file, with the slot, the pid, the database and the Redis index. The
 * other half did not — **nothing pointed at the log.** An instrument that is
 * written and never read answers no question at all, and the whole reason #761
 * is open is that a question could not be answered after the fact.
 *
 * So this is deliberately printed only when the `test` step FAILS. A summary
 * nobody needs, printed on every green run, is a summary people learn to scroll
 * past.
 *
 * The one thing it computes rather than lists is the collision: **two different
 * PIDs holding one slot with overlapping windows.** That is not a theory about
 * what might have happened — one slot means one database and one Redis index, so
 * an overlap is two processes sharing them, which is the shape that produces
 * foreign-key violations in files whose authors did nothing wrong.
 */

interface Window {
  pid: number;
  file: string;
  start: number;
  end: number;
}

export interface AttributionReport {
  lines: number;
  slots: Map<number, { pids: Set<number>; files: Set<string>; database: string; redis: string }>;
  /** Pairs of windows on one slot, held by different processes, that overlap. */
  collisions: Array<{ slot: number; a: Window; b: Window }>;
}

export function readAttribution(path: string = ATTRIBUTION_LOG): AttributionReport | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null; // no log is a fact about the run, not an error to raise here
  }
  const lines: AttributionLine[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      lines.push(JSON.parse(line) as AttributionLine);
    } catch {
      // A torn last line is expected: several processes append concurrently and
      // the run may have been killed mid-write. Skipping it loses one file's
      // record; refusing the whole log would lose the diagnosis.
    }
  }
  if (lines.length === 0) return null;

  const slots: AttributionReport["slots"] = new Map();
  const open = new Map<string, AttributionLine>();
  const windows: Window[] = [];
  const slotOf = new Map<string, number>();

  for (const line of lines) {
    const entry = slots.get(line.slot) ?? {
      pids: new Set<number>(),
      files: new Set<string>(),
      database: line.database,
      redis: line.redis,
    };
    entry.pids.add(line.pid);
    entry.files.add(line.file);
    slots.set(line.slot, entry);

    const key = `${line.pid}:${line.file}`;
    if (line.event === "start") {
      open.set(key, line);
    } else {
      const started = open.get(key);
      if (started) {
        open.delete(key);
        windows.push({
          pid: line.pid,
          file: line.file,
          start: Date.parse(started.at),
          end: Date.parse(line.at),
        });
        slotOf.set(`${line.pid}:${line.file}:${Date.parse(started.at)}`, line.slot);
      }
    }
  }

  // A file that started and never ended is the interesting case — a worker that
  // died mid-file. Give it an open-ended window so it can still collide.
  for (const started of open.values()) {
    windows.push({
      pid: started.pid,
      file: started.file,
      start: Date.parse(started.at),
      end: Number.POSITIVE_INFINITY,
    });
    slotOf.set(`${started.pid}:${started.file}:${Date.parse(started.at)}`, started.slot);
  }

  const bySlot = new Map<number, Window[]>();
  for (const w of windows) {
    const slot = slotOf.get(`${w.pid}:${w.file}:${w.start}`);
    if (slot === undefined) continue;
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), w]);
  }

  const collisions: AttributionReport["collisions"] = [];
  for (const [slot, ws] of bySlot) {
    const sorted = [...ws].sort((a, b) => a.start - b.start);
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i]!;
        const b = sorted[j]!;
        if (b.start >= a.end) break; // sorted by start: nothing later can overlap either
        // Same pid on one slot is ordinary — vitest runs a worker's files in
        // sequence and the windows abut. Only two PROCESSES sharing a slot is
        // the defect.
        if (a.pid !== b.pid) collisions.push({ slot, a, b });
      }
    }
  }
  return { lines: lines.length, slots, collisions };
}

/** The block the gate prints when the test step fails. Empty string when there is nothing to say. */
export function formatAttribution(report: AttributionReport | null): string {
  if (!report) {
    return (
      `\nNo worker-attribution log at ${ATTRIBUTION_LOG}.\n` +
      `  It is written by test/setup/attribution-hooks.ts and truncated per run, so an absent log\n` +
      `  means the run did not reach the suite — not that the workers were well behaved (#761).`
    );
  }
  const out: string[] = [`\nWorker attribution — ${report.lines} lines (#761)`];
  for (const [slot, s] of [...report.slots].sort((a, b) => a[0] - b[0])) {
    // 🔴 COUNT the processes, never list them. Vitest forks a process per test
    // FILE, so a slot accumulates one pid per file it ran — the first version of
    // this printed all 346 of them on one line, three times, and buried the only
    // sentence that mattered. An instrument whose output has to be scrolled past
    // is one nobody reads, which is the whole reason #761 could not be answered.
    //
    // Their being different is also NOT the defect: sequential files on one
    // worker have abutting windows and never overlap. Only an OVERLAP is the
    // collision, and that is computed below rather than eyeballed from this line.
    out.push(
      `  slot ${slot}: ${s.files.size} file(s) across ${s.pids.size} process(es), ` +
        `db ${s.database}, redis ${s.redis}`,
    );
  }
  if (report.collisions.length === 0) {
    out.push(`  no slot was held by two processes at once.`);
    return out.join("\n");
  }
  out.push(
    `\n  🔴 ${report.collisions.length} COLLISION(S) — two processes on one slot, which means one`,
    `     database and one Redis index shared. This is the shape that produces foreign-key`,
    `     violations in files whose authors did nothing wrong:`,
  );
  for (const c of report.collisions.slice(0, 10)) {
    out.push(`     slot ${c.slot}: pid ${c.a.pid} ${c.a.file}`);
    out.push(`              vs pid ${c.b.pid} ${c.b.file}`);
  }
  if (report.collisions.length > 10) {
    out.push(`     … and ${report.collisions.length - 10} more`);
  }
  return out.join("\n");
}
