import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetMediaStorage,
  setStorageRuntime,
  withWindow,
  type PanelLocation,
} from "../../src/lib/storage/s3-storage.js";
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
afterEach(() => resetMediaStorage());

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
