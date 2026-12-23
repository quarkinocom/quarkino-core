import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  getMediaStorage,
  resetMediaStorage,
  setStorageRuntime,
  setStorageWriteJournal,
  storageForTarget,
} = await import("../../src/lib/storage/s3-storage.js");
const { journalWrite } = await import("../../src/repositories/storage/storage-write.repository.js");

/**
 * Every write to a location is journaled before its bytes move (#178).
 *
 * The race tests wire the journal around memory stores of their own; this file
 * checks the real wiring: what `storageForTarget` and `getMediaStorage` hand
 * out, on the disk location, once the runtime has registered the journal.
 *
 *   J1. 🔴 a put and a streamed put through `storageForTarget` each leave an
 *       entry naming the location and the key.
 *   J2. 🔴 so does a put through `getMediaStorage`, at the active location.
 *   J3. a second write of one key renews its entry rather than adding one.
 */

beforeEach(async () => {
  await resetDatabase();
  resetMediaStorage();
  setStorageRuntime({ activeLocation: "local" });
  setStorageWriteJournal(journalWrite);
});
afterEach(() => {
  setStorageWriteJournal(null);
  resetMediaStorage();
});

const entries = () =>
  prisma.storageWrite.findMany({ select: { location: true, key: true }, orderBy: { key: "asc" } });

describe("the write journal, as the runtime wires it", () => {
  it("🔴 J1 journals a put and a streamed put through storageForTarget", async () => {
    const storage = storageForTarget("local");
    const key = await storage.put({
      body: Buffer.from(`journal ${crypto.randomUUID()}`),
      contentType: "text/plain",
    });
    const streamed = `exports/journal-${crypto.randomUUID()}.csv`;
    await storage.putStream({
      body: Readable.from([Buffer.from("a,b\n")]),
      key: streamed,
      contentType: "text/csv",
    });
    expect(await entries()).toEqual(
      [
        { location: "local", key },
        { location: "local", key: streamed },
      ].sort((a, b) => a.key.localeCompare(b.key)),
    );
    await storage.delete(key);
    await storage.delete(streamed);
  });

  it("🔴 J2 journals a put through getMediaStorage, at the active location", async () => {
    const storage = getMediaStorage();
    const key = await storage.put({
      body: Buffer.from(`active ${crypto.randomUUID()}`),
      contentType: "text/plain",
    });
    expect(await entries()).toEqual([{ location: "local", key }]);
    await storage.delete(key);
  });

  it("J3 renews the entry of a key written twice", async () => {
    const storage = storageForTarget("local");
    const body = Buffer.from(`twice ${crypto.randomUUID()}`);
    const key = await storage.put({ body, contentType: "text/plain" });
    await prisma.storageWrite.update({
      where: { location_key: { location: "local", key } },
      data: { createdAt: new Date(Date.now() - 86_400_000), leftBehind: true },
    });
    await storage.put({ body, contentType: "text/plain" });
    const row = await prisma.storageWrite.findUniqueOrThrow({
      where: { location_key: { location: "local", key } },
    });
    expect(row.leftBehind).toBe(false);
    expect(Date.now() - row.createdAt.getTime()).toBeLessThan(60_000);
    expect(await prisma.storageWrite.count()).toBe(1);
    await storage.delete(key);
  });
});
