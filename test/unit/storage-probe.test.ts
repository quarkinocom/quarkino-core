import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The storage half of readiness is cached and cheap (#158, decision G).
 *
 * Scenario-first:
 *   P1. 🔴 within the window a poll does not touch storage at all.
 *   P2. a stale answer starts ONE refresh and is returned without waiting.
 *   P3. a missing canary is written once; after that a poll is one HEAD.
 *   P4. an outage answers false and never throws.
 */
const calls = vi.hoisted(() => ({
  head: 0,
  put: 0,
  down: false,
  objects: new Map<string, Buffer>(),
}));
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const { memoryStorage } = await import("../helpers/storage.js");
  const fake = memoryStorage("probe", calls.objects);
  const counted = {
    ...fake,
    headObject: (key: string) => {
      calls.head += 1;
      return calls.down ? Promise.reject(new Error("down")) : fake.headObject(key);
    },
    put: (input: Parameters<typeof fake.put>[0]) => {
      calls.put += 1;
      return calls.down ? Promise.reject(new Error("down")) : fake.put(input);
    },
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    storageForTarget: () => counted,
    rawStorageFor: () => counted,
  };
});

const { checkStorage, resetStorageProbe, STORAGE_PROBE_TTL_MS, STORAGE_CANARY_KEY } =
  await import("../../src/services/health/storage-probe.js");

beforeEach(() => {
  resetStorageProbe();
  calls.head = 0;
  calls.put = 0;
  calls.down = false;
  calls.objects.clear();
});
afterEach(() => resetStorageProbe());

describe("the storage probe", () => {
  it("🔴 P1 — a poll inside the window asks storage nothing", async () => {
    expect(await checkStorage(1_000)).toBe(true);
    const asked = calls.head + calls.put;
    for (let i = 0; i < 20; i++) expect(await checkStorage(1_000 + i)).toBe(true);
    expect(calls.head + calls.put).toBe(asked);
  });

  it("P2 — a stale answer is returned at once while one refresh runs", async () => {
    expect(await checkStorage(0)).toBe(true);
    calls.down = true;
    const later = STORAGE_PROBE_TTL_MS + 1;
    // Still the previous answer: the poll does not wait for storage.
    expect(await checkStorage(later)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await checkStorage(later + 1)).toBe(false);
  });

  it("P3 — the canary is written once, then only looked at", async () => {
    await checkStorage(0);
    expect(calls.objects.has(STORAGE_CANARY_KEY)).toBe(true);
    expect(calls.put).toBe(1);
    resetStorageProbe();
    await checkStorage(0);
    expect(calls.put).toBe(1);
  });

  it("P4 — an outage is false, not an exception", async () => {
    calls.down = true;
    await expect(checkStorage(0)).resolves.toBe(false);
  });
});
