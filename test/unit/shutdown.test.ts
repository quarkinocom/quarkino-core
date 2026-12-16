import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SHUTDOWN_GRACE_SECONDS,
  shutdownGraceSeconds,
  shutdownWithin,
  stopOnSignals,
} from "../../src/lib/shutdown.js";

/**
 * Stopping within a grace period (M81 T81.4).
 *
 * The clock is the test's: what is asserted is WHEN the process gives up, to
 * the millisecond, and that it does not give up before. `exit` is a double,
 * because the thing under test is the timer and not `process.exit`.
 */

const never = () => new Promise<never>(() => undefined);

function harness(close: () => Promise<unknown>, graceSeconds = 10) {
  const exits: number[] = [];
  const said: { level: "info" | "error"; message: string }[] = [];
  return {
    exits,
    said,
    options: {
      graceSeconds,
      close,
      exit: (code: number) => {
        exits.push(code);
      },
      log: {
        info: (message: string) => said.push({ level: "info" as const, message }),
        error: (message: string) => said.push({ level: "error" as const, message }),
      },
    },
  };
}

describe("shutdown within a grace period (T81.4)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("AC5 — closing that never finishes: the process exits with 1 when the grace period is over, and not a millisecond before", async () => {
    const { exits, said, options } = harness(never, 10);
    void shutdownWithin(options);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([1]);
    expect(said).toEqual([
      {
        level: "error",
        message: "not closed after 10 s (SHUTDOWN_GRACE_SECONDS): exiting with what remains",
      },
    ]);
    // Once: nothing exits twice however long the close goes on not finishing.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(exits).toEqual([1]);
  });

  it("AC5 — the grace period is the one configured, not a constant", async () => {
    const { exits, options } = harness(never, 3);
    void shutdownWithin(options);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([1]);
  });

  it("closing that finishes in time exits with 0, and the deadline is disarmed", async () => {
    let finish: () => void = () => undefined;
    const { exits, said, options } = harness(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const done = shutdownWithin(options);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(exits).toEqual([]);
    finish();
    await done;
    expect(exits).toEqual([0]);
    // No timer is left to fire after a clean stop.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(exits).toEqual([0]);
    expect(said).toEqual([]);
  });

  it("closing that fails exits with 1 at once, and says why", async () => {
    const { exits, said, options } = harness(() => Promise.reject(new Error("redis went away")));
    await shutdownWithin(options);
    expect(exits).toEqual([1]);
    expect(said).toEqual([{ level: "error", message: "closing failed: redis went away" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a signal starts one shutdown; the same signal again exits at once", async () => {
    const signals = new EventEmitter();
    let closes = 0;
    const { exits, said, options } = harness(() => {
      closes += 1;
      return never();
    });
    stopOnSignals(options, signals as unknown as Pick<NodeJS.Process, "on">);
    signals.emit("SIGTERM");
    expect(closes).toBe(1);
    expect(said[0]).toEqual({
      level: "info",
      message: "received SIGTERM: closing, with 10 s to finish (SHUTDOWN_GRACE_SECONDS)",
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(exits).toEqual([]);
    signals.emit("SIGINT");
    expect(closes).toBe(1);
    expect(exits).toEqual([1]);
  });

  it("the worker reads the grace period from the environment, and anything that is not one is the default", () => {
    expect(shutdownGraceSeconds({})).toBe(DEFAULT_SHUTDOWN_GRACE_SECONDS);
    expect(DEFAULT_SHUTDOWN_GRACE_SECONDS).toBe(10);
    expect(shutdownGraceSeconds({ SHUTDOWN_GRACE_SECONDS: "25" })).toBe(25);
    for (const bad of ["", "soon", "0", "-5", "601", "NaN"]) {
      expect(shutdownGraceSeconds({ SHUTDOWN_GRACE_SECONDS: bad }), bad).toBe(10);
    }
  });
});
