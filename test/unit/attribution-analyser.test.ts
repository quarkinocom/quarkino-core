import { describe, expect, it } from "vitest";
import { collisions, windows } from "../../scripts/test-attribution.js";
import type { AttributionLine } from "../setup/attribution.js";

/**
 * The tool that will diagnose the next #761, tested on the shape of the last one.
 *
 * Its whole value is one distinction: a slot legitimately passes through many
 * processes over a run (Vitest's `isolate: true` hands each file a fresh fork),
 * and that must not be reported — while two processes inside a slot at the SAME
 * moment must be, because a slot is a database and a Redis index.
 *
 * Get that wrong in the noisy direction and the tool cries collision on every
 * run until somebody stops reading it. Get it wrong in the quiet direction and
 * it stays silent through exactly the event it exists for.
 */

const at = (seconds: number) => new Date(Date.UTC(2026, 8, 9, 10, 0, seconds)).toISOString();

function line(
  event: "start" | "end",
  slot: number,
  pid: number,
  file: string,
  seconds: number,
): AttributionLine {
  return { event, slot, pid, file, at: at(seconds), database: `db_w${slot}`, redis: String(slot) };
}

describe("the attribution analyser (#761)", () => {
  it("pairs a start with its end, per process and file", () => {
    const w = windows([line("start", 1, 100, "a.test.ts", 0), line("end", 1, 100, "a.test.ts", 2)]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ slot: 1, pid: 100, file: "a.test.ts" });
  });

  it("🔴 reports two processes inside one slot at the same moment", () => {
    const found = collisions(
      windows([
        line("start", 1, 100, "seed-divisions.test.ts", 0),
        line("start", 1, 200, "reminders.test.ts", 1),
        line("end", 1, 200, "reminders.test.ts", 5),
        line("end", 1, 100, "seed-divisions.test.ts", 9),
      ]),
    );
    expect(found).toHaveLength(1);
    // Both sides are named: "which two files were in there together" is the
    // question, and one file plus a count does not answer it.
    expect(found[0]!.map((w) => w.file).sort()).toEqual([
      "reminders.test.ts",
      "seed-divisions.test.ts",
    ]);
  });

  it("🔴 does NOT report a slot reused sequentially by different processes", () => {
    // The false positive that would make the tool useless: this is what every
    // healthy run looks like under `isolate: true`.
    expect(
      collisions(
        windows([
          line("start", 2, 300, "a.test.ts", 0),
          line("end", 2, 300, "a.test.ts", 2),
          line("start", 2, 400, "b.test.ts", 3),
          line("end", 2, 400, "b.test.ts", 4),
        ]),
      ),
    ).toEqual([]);
  });

  it("does not report overlapping files in DIFFERENT slots — that is the design working", () => {
    expect(
      collisions(
        windows([
          line("start", 1, 100, "a.test.ts", 0),
          line("start", 2, 200, "b.test.ts", 1),
          line("end", 2, 200, "b.test.ts", 5),
          line("end", 1, 100, "a.test.ts", 6),
        ]),
      ),
    ).toEqual([]);
  });

  it("🔴 keeps a file that never finished, and treats it as still open", () => {
    // A run killed mid-file leaves a start with no end, and that file is often
    // the one worth seeing. Dropping it would hide the case; closing it at the
    // start instant would hide the overlap.
    const w = windows([
      line("start", 1, 100, "hung.test.ts", 0),
      line("start", 1, 200, "other.test.ts", 1),
      line("end", 1, 200, "other.test.ts", 2),
    ]);
    expect(w).toHaveLength(2);
    expect(collisions(w)).toHaveLength(1);
  });

  it("🔴 never reports ONE process against itself, which the open-window rule makes reachable", () => {
    // The guard whose sabotage passed until this case existed. A worker that
    // left a file open — killed mid-run, or a hook that never returned — and
    // then started the next one has two overlapping windows under a single PID.
    // Reporting that as a collision would accuse a healthy worker of sharing a
    // database with itself, which is both false and the fastest way to make
    // somebody stop trusting the output.
    const w = windows([
      line("start", 1, 100, "left-open.test.ts", 0),
      line("start", 1, 100, "next.test.ts", 1),
      line("end", 1, 100, "next.test.ts", 3),
    ]);
    expect(w).toHaveLength(2);
    expect(collisions(w)).toEqual([]);
  });

  it("ignores a stray end with no start rather than inventing a window", () => {
    expect(windows([line("end", 1, 100, "orphan.test.ts", 5)])).toEqual([]);
  });
});
