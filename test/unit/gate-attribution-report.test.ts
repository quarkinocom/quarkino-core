import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatAttribution, readAttribution } from "../../scripts/gate/attribution-report.js";

/**
 * The gate's worker-attribution report (#761 AC 3).
 *
 * The log has been written per test file since `73a418cf`. What was missing is
 * that **nothing read it** — the gate failed and said which step, never which
 * worker. An instrument that is written and never read answers no question, and
 * #761 is open precisely because a question could not be answered afterwards.
 *
 * The collision case is the one worth testing: two PIDs holding one slot with
 * overlapping windows. One slot is one database and one Redis index, so an
 * overlap is two processes sharing them — the shape that produces foreign-key
 * violations in files whose authors did nothing wrong.
 */
describe("gate attribution report (#761)", () => {
  function logWith(lines: object[]): string {
    const dir = mkdtempSync(join(tmpdir(), "attr-"));
    const path = join(dir, "attribution.jsonl");
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return path;
  }

  const base = { database: "qc_test_w1", redis: "1", slot: 1 };

  it("reports a clean run as clean — one process per slot is ordinary", () => {
    const path = logWith([
      { ...base, event: "start", pid: 10, file: "a.test.ts", at: "2026-09-14T10:00:00.000Z" },
      { ...base, event: "end", pid: 10, file: "a.test.ts", at: "2026-09-14T10:00:01.000Z" },
      // The SAME pid running the next file is how vitest works: a worker takes
      // its files in sequence and the windows abut. Reporting that as a
      // collision would make the check fire on every run and be turned off.
      { ...base, event: "start", pid: 10, file: "b.test.ts", at: "2026-09-14T10:00:01.000Z" },
      { ...base, event: "end", pid: 10, file: "b.test.ts", at: "2026-09-14T10:00:02.000Z" },
    ]);
    const report = readAttribution(path);
    expect(report?.collisions).toEqual([]);
    expect(formatAttribution(report)).toContain("no slot was held by two processes at once");
  });

  it("names the collision when two processes overlap on one slot", () => {
    const path = logWith([
      { ...base, event: "start", pid: 10, file: "a.test.ts", at: "2026-09-14T10:00:00.000Z" },
      { ...base, event: "start", pid: 99, file: "b.test.ts", at: "2026-09-14T10:00:00.500Z" },
      { ...base, event: "end", pid: 10, file: "a.test.ts", at: "2026-09-14T10:00:02.000Z" },
      { ...base, event: "end", pid: 99, file: "b.test.ts", at: "2026-09-14T10:00:03.000Z" },
    ]);
    const report = readAttribution(path);
    expect(report?.collisions).toHaveLength(1);
    const text = formatAttribution(report);
    expect(text).toContain("COLLISION");
    // Both sides named, because "there was a collision" does not tell anyone
    // which two files to look at.
    expect(text).toContain("a.test.ts");
    expect(text).toContain("b.test.ts");
    expect(text).toContain("pid 10");
    expect(text).toContain("pid 99");
  });

  it("treats a file that never ended as still running, so a dead worker still collides", () => {
    const path = logWith([
      { ...base, event: "start", pid: 10, file: "a.test.ts", at: "2026-09-14T10:00:00.000Z" },
      { ...base, event: "start", pid: 99, file: "b.test.ts", at: "2026-09-14T10:00:05.000Z" },
      { ...base, event: "end", pid: 99, file: "b.test.ts", at: "2026-09-14T10:00:06.000Z" },
    ]);
    // A worker killed mid-file is exactly the case a diagnosis needs, and it is
    // the case an end-line-only reading would drop.
    expect(readAttribution(path)?.collisions).toHaveLength(1);
  });

  it("survives a torn line rather than refusing the whole log", () => {
    const dir = mkdtempSync(join(tmpdir(), "attr-"));
    const path = join(dir, "attribution.jsonl");
    writeFileSync(
      path,
      JSON.stringify({
        ...base,
        event: "start",
        pid: 10,
        file: "a.test.ts",
        at: "2026-09-14T10:00:00.000Z",
      }) + '\n{"event":"end","slot"\n',
    );
    // Several processes append concurrently and a run can be killed mid-write.
    // Losing one file's record costs part of a diagnosis; refusing the log costs
    // all of it.
    expect(readAttribution(path)?.lines).toBe(1);
  });

  it("says so when there is no log, rather than implying the workers behaved", () => {
    const text = formatAttribution(readAttribution(join(tmpdir(), "definitely-absent.jsonl")));
    expect(text).toContain("No worker-attribution log");
    expect(text).toContain("not that the workers were well behaved");
  });
});
