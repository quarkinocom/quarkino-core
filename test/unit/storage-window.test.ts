import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const told = vi.hoisted(() => [] as { key: string; options: { dedupeKey?: string } }[]);
const queue = vi.hoisted(() => ({ down: false }));
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: (key: string, _context: unknown, options: { dedupeKey?: string }) => {
    if (queue.down) return Promise.reject(new Error("the queue is down"));
    told.push({ key, options });
    return Promise.resolve({});
  },
}));
import {
  onStorageWindowUsed,
  rawStorageFor,
  resetMediaStorage,
  setStorageRuntime,
  storageForTarget,
  getMediaStorage,
  withWindow,
  type PanelLocation,
  type StorageWindowEvent,
} from "../../src/lib/storage/s3-storage.js";
import {
  alertOnWindowUse,
  resetWindowAlertsForTests,
} from "../../src/services/storage/storage-runtime.service.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import {
  storageFallbackReads,
  storageMirrorFailures,
} from "../../src/lib/metrics/storage-counters.js";
import { collectStream, memoryStorage } from "../helpers/storage.js";

/**
 * The window around a migration (#158 B): reads fall back on "no such object"
 * and on nothing else; writes and deletes are repeated at the mirror, and a
 * mirror that refuses never fails the write.
 *
 *   W1. 🔴 a missing object is read from the fallback, and counted.
 *   W2. 🔴 a refusal (not "missing") is NOT read from the fallback.
 *   W3. without a fallback or mirror the driver is returned as it is.
 *   W4. 🔴 put, putStream and delete are repeated at the mirror.
 *   W5. 🔴 a mirror that refuses is counted; the write still succeeds.
 *   W6. 🔴 a public mirror receives nothing.
 *   W7. 🔴 every driver a row resolves goes through the window, the raw one does not.
 *   W8. 🔴 each use is reported, and the operators hear of it once an hour per location.
 */

type Store = ReturnType<typeof memoryStorage>;
let stores: Map<string, Store>;
const driverOf = (name: string): MediaStorage => {
  if (!stores.has(name)) stores.set(name, memoryStorage(name));
  return stores.get(name)!;
};
const store = (name: string) => driverOf(name) as Store;

function panel(name: string, isPublicBucket: boolean): PanelLocation {
  return {
    name,
    isPublicBucket,
    revision: "1",
    config: {
      endpoint: "https://objects.example.net",
      region: "eu-1",
      bucket: name,
      accessKeyId: "id",
      secretAccessKey: "secret",
      forcePathStyle: true,
      publicBaseUrl: "",
    },
  };
}

async function counted(
  counter: { get(): Promise<{ values: { labels: object; value: number }[] }> },
  labels: Record<string, string>,
): Promise<number> {
  const metric = await counter.get();
  const found = metric.values.find((v) =>
    Object.entries(labels).every(([k, x]) => (v.labels as Record<string, unknown>)[k] === x),
  );
  return found?.value ?? 0;
}

beforeEach(() => {
  resetMediaStorage();
  stores = new Map();
  storageFallbackReads.reset();
  storageMirrorFailures.reset();
});
afterEach(() => {
  resetMediaStorage();
  onStorageWindowUsed(null);
});

describe("storage window — W1–W3, the fallback", () => {
  it("🔴 W1 reads a missing object from the fallback, and counts it", async () => {
    setStorageRuntime({ fallbackLocation: "old" });
    store("old").objects.set("media/a.png", Buffer.from("old bytes"));
    const windowed = withWindow("new", driverOf);

    const object = await windowed.getObject("media/a.png");
    expect((await collectStream(object.body)).toString()).toBe("old bytes");
    expect(await windowed.headObject("media/a.png")).toMatchObject({ contentLength: 9 });
    expect(await counted(storageFallbackReads, { location: "new", fallback: "old" })).toBe(2);
  });

  it("🔴 W2 does not read around a refusal: the location's own error is reported", async () => {
    setStorageRuntime({ fallbackLocation: "old" });
    store("old").objects.set("media/a.png", Buffer.from("old bytes"));
    const refusing: MediaStorage = {
      ...store("new"),
      getObject: () =>
        Promise.reject(Object.assign(new Error("Access Denied"), { name: "AccessDenied" })),
      headObject: () =>
        Promise.reject(Object.assign(new Error("Access Denied"), { name: "AccessDenied" })),
    };
    const windowed = withWindow("new", (name) => (name === "new" ? refusing : driverOf(name)));

    await expect(windowed.getObject("media/a.png")).rejects.toThrow("Access Denied");
    expect(await counted(storageFallbackReads, { location: "new", fallback: "old" })).toBe(0);
  });

  it("W3 is the driver itself when nothing is configured, and for the fallback location", () => {
    expect(withWindow("new", driverOf)).toBe(driverOf("new"));
    setStorageRuntime({ fallbackLocation: "old" });
    expect(withWindow("old", driverOf)).toBe(driverOf("old"));
  });
});

describe("storage window — W4–W6, the mirror", () => {
  it("🔴 W4 repeats put, putStream and delete at the mirror", async () => {
    setStorageRuntime({ mirrorLocation: "copy" });
    const windowed = withWindow("main", driverOf);

    const key = await windowed.put({ body: Buffer.from("one"), contentType: "image/png" });
    await windowed.putStream({
      body: (await import("node:stream")).Readable.from([Buffer.from("two")]),
      key: "exports/two.csv",
      contentType: "text/csv",
    });
    expect(store("copy").objects.get(key)?.toString()).toBe("one");
    expect(store("copy").objects.get("exports/two.csv")?.toString()).toBe("two");

    await windowed.delete(key);
    expect(store("main").objects.has(key)).toBe(false);
    expect(store("copy").objects.has(key)).toBe(false);
  });

  it("🔴 W5 counts a mirror that refuses, and the write still succeeds", async () => {
    setStorageRuntime({ mirrorLocation: "copy" });
    const broken: MediaStorage = {
      ...store("copy"),
      put: () => Promise.reject(new Error("mirror down")),
    };
    const windowed = withWindow("main", (name) => (name === "copy" ? broken : driverOf(name)));

    const key = await windowed.put({ body: Buffer.from("one"), contentType: "image/png" });
    expect(store("main").objects.get(key)?.toString()).toBe("one");
    expect(await counted(storageMirrorFailures, { mirror: "copy", operation: "put" })).toBe(1);
  });

  it("🔴 W6 sends nothing to a mirror declared public", async () => {
    setStorageRuntime({
      mirrorLocation: "copy",
      panelLocations: new Map([["copy", panel("copy", true)]]),
    });
    const windowed = withWindow("main", driverOf);

    const key = await windowed.put({ body: Buffer.from("private"), contentType: "image/png" });
    expect(store("copy").objects.has(key)).toBe(false);
    expect(await counted(storageMirrorFailures, { mirror: "copy", operation: "put" })).toBe(1);
  });
});

describe("storage window — W7, where it applies", () => {
  it("🔴 wraps what storageForTarget and getMediaStorage hand out, and not rawStorageFor", () => {
    expect(storageForTarget("local")).toBe(rawStorageFor("local"));
    setStorageRuntime({ activeLocation: "local", fallbackLocation: "s3" });
    expect(storageForTarget("local")).not.toBe(rawStorageFor("local"));
    expect(getMediaStorage()).not.toBe(rawStorageFor("local"));
    expect(rawStorageFor("local")).toBe(rawStorageFor("local"));
  });
});

describe("storage window — W8, the alert", () => {
  it("🔴 reports a fallback read and a mirror failure to the listener", async () => {
    const heard: StorageWindowEvent[] = [];
    onStorageWindowUsed((event) => heard.push(event));
    setStorageRuntime({ fallbackLocation: "old", mirrorLocation: "copy" });
    store("old").objects.set("media/a.png", Buffer.from("x"));
    const broken: MediaStorage = { ...store("copy"), put: () => Promise.reject(new Error("down")) };
    const windowed = withWindow("new", (name) => (name === "copy" ? broken : driverOf(name)));

    await windowed.getObject("media/a.png");
    await windowed.put({ body: Buffer.from("y"), key: "media/b.png", contentType: "image/png" });

    expect(heard).toEqual([
      { kind: "fallback", location: "new", other: "old", key: "media/a.png" },
      { kind: "mirror", location: "new", other: "copy", key: "media/b.png" },
    ]);
  });

  it("🔴 notifies the operators once an hour per location and kind", async () => {
    told.length = 0;
    resetWindowAlertsForTests();
    const event: StorageWindowEvent = { kind: "fallback", location: "new", other: "old", key: "k" };
    await alertOnWindowUse(event, new Date("2026-12-22T10:05:00Z"));
    await alertOnWindowUse(event, new Date("2026-12-22T10:55:00Z"));
    await alertOnWindowUse({ ...event, kind: "mirror" }, new Date("2026-12-22T10:56:00Z"));
    await alertOnWindowUse(event, new Date("2026-12-22T11:01:00Z"));
    // Once per hour, location and kind in this process; the outbox key is the same
    // across processes, so another process's message for the hour is a duplicate there.
    expect(told.map((t) => t.key)).toEqual(Array(3).fill("admin.storage_window_alert"));
    expect(new Set(told.map((t) => t.options.dedupeKey)).size).toBe(3);
  });

  it("🔴 an alert that could not be queued is tried again in the same hour (#356)", async () => {
    told.length = 0;
    resetWindowAlertsForTests();
    const event: StorageWindowEvent = { kind: "fallback", location: "new", other: "old", key: "k" };
    queue.down = true;
    await alertOnWindowUse(event, new Date("2026-12-22T10:05:00Z"));
    queue.down = false;
    expect(told).toHaveLength(0);
    await alertOnWindowUse(event, new Date("2026-12-22T10:06:00Z"));
    await alertOnWindowUse(event, new Date("2026-12-22T10:07:00Z"));
    expect(told).toHaveLength(1);
  });
});
