import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startHeartbeat } from "../../src/worker/heartbeat.js";
import { workerIsHealthy } from "../../src/worker/health.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "heartbeat-"));
  file = join(dir, "beat");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("the worker's heartbeat", () => {
  it("writes the time once Redis has answered", async () => {
    const heartbeat = startHeartbeat({ ping: async () => "PONG", file, now: () => 1234 });
    expect(await heartbeat.beat()).toBe(true);
    heartbeat.stop();
    expect(readFileSync(file, "utf8")).toBe("1234");
  });

  it("writes nothing when the PING fails, and says so", async () => {
    const failures: unknown[] = [];
    const heartbeat = startHeartbeat({
      ping: async () => {
        throw new Error("connection lost");
      },
      file,
      onFailure: (error) => failures.push(error),
    });
    expect(await heartbeat.beat()).toBe(false);
    heartbeat.stop();
    expect(() => readFileSync(file)).toThrow();
    expect(failures.length).toBeGreaterThan(0);
  });

  it("writes nothing when Redis never answers", async () => {
    vi.useFakeTimers();
    const heartbeat = startHeartbeat({
      ping: () => new Promise(() => undefined),
      file,
      pingTimeoutMs: 100,
    });
    const beat = heartbeat.beat();
    await vi.advanceTimersByTimeAsync(200);
    expect(await beat).toBe(false);
    heartbeat.stop();
    expect(() => readFileSync(file)).toThrow();
  });

  it("beats again on its interval", async () => {
    vi.useFakeTimers();
    let n = 0;
    const heartbeat = startHeartbeat({
      ping: async () => "PONG",
      file,
      intervalMs: 1000,
      now: () => ++n,
    });
    await vi.advanceTimersByTimeAsync(3100);
    heartbeat.stop();
    expect(n).toBeGreaterThanOrEqual(4);
  });
});

describe("the worker's health check", () => {
  it("is healthy for a recent beat, unhealthy for a stale, missing or garbled one", () => {
    writeFileSync(file, "100000");
    expect(workerIsHealthy(file, 60_000, 130_000)).toBe(true);
    expect(workerIsHealthy(file, 60_000, 200_000)).toBe(false);
    writeFileSync(file, "not a time");
    expect(workerIsHealthy(file, 60_000, 130_000)).toBe(false);
    expect(workerIsHealthy(join(dir, "missing"), 60_000, 130_000)).toBe(false);
  });
});
