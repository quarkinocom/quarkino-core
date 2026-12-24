import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COUNTS_AT_ONCE, COUNT_TIMEOUT_MS, inTime } from "./list-count.js";

/** A read that ends when it is told to, as a slow query does. */
function slowReads() {
  const started: number[] = [];
  const end: (() => void)[] = [];
  const read = (name: number) => () => {
    started.push(name);
    return new Promise<number>((resolve) => end.push(() => resolve(name)));
  };
  return { started, end, read };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("inTime — how counts share the database (#222)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("🔴 reads no more than so many at once, and one that is given up on keeps its turn", async () => {
    const { started, end, read } = slowReads();
    const names = Array.from({ length: COUNTS_AT_ONCE * 2 }, (_, index) => index);
    const counts = names.map((name) => inTime(read(name)));
    expect(started).toEqual(names.slice(0, COUNTS_AT_ONCE));

    // The time is up for all of them. The first ones' queries still run.
    await vi.advanceTimersByTimeAsync(COUNT_TIMEOUT_MS);
    expect(await Promise.all(counts)).toEqual(names.map(() => null));
    const next = inTime(read(100));
    await settle();
    expect(started).toHaveLength(COUNTS_AT_ONCE);

    // One query ends: its turn goes to who is still waiting, and those whose
    // time was up before their turn came are never read.
    end[0]!();
    await settle();
    expect(started).toEqual([...names.slice(0, COUNTS_AT_ONCE), 100]);
    end.slice(1).forEach((finish) => finish());
    expect(await next).toBe(100);
  });

  it("a read that fails gives its turn back", async () => {
    const failing = () => Promise.reject(new Error("no"));
    for (let i = 0; i < COUNTS_AT_ONCE + 1; i++) {
      await expect(inTime(failing)).rejects.toThrow("no");
    }
    expect(await inTime(() => Promise.resolve(3))).toBe(3);
  });
});
