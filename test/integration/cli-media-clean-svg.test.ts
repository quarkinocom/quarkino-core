import { beforeEach, describe, expect, it, vi } from "vitest";
import { cli } from "../helpers/cli.js";
import { useLocalMedia } from "../helpers/local-media.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { storageForTarget } = await import("../../src/lib/storage/s3-storage.js");
const { readObjectBytes } = await import("../../src/lib/storage/media-storage.js");
const { sanitizeSvg } = await import("../../src/services/media/svg.js");

/** `quarkino media clean-svg [--dry-run]`, over real files and the real table. */
useLocalMedia();

const OLD =
  '<svg xmlns="http://www.w3.org/2000/svg" id="a"onload="alert(1)"><path d="M0 0"/></svg>';
const CLEAN = sanitizeSvg(OLD);

async function stored(name: string, body: string, checksum = name) {
  const storage = storageForTarget("local");
  const storageKey = await storage.put({
    key: `media/${name}.svg`,
    body: Buffer.from(body),
    contentType: "image/svg+xml",
  });
  const { id } = await prisma.asset.create({
    data: {
      kind: "SVG",
      storageKey,
      storageTarget: "local",
      mimeType: "image/svg+xml",
      sizeBytes: Buffer.byteLength(body),
      originalName: `${name}.svg`,
      checksum,
    },
  });
  return { id, read: async () => (await readObjectBytes(storage, storageKey)).toString("utf8") };
}

beforeEach(async () => resetDatabase());

describe("quarkino media clean-svg", () => {
  it("🔴 writes the clean bytes under the file's own key, and says what they are on the row", async () => {
    const old = await stored("old", OLD);
    const fine = await stored("fine", CLEAN);

    const dry = await cli(["media", "clean-svg", "--dry-run", "--json"]);
    expect(dry.code).toBe(0);
    expect(dry.json().result).toEqual({ checked: 2, cleaned: [old.id], failed: [] });
    expect(await old.read()).toBe(OLD);

    const run = await cli(["media", "clean-svg", "--json"]);
    expect(run.code).toBe(0);
    expect(await old.read()).toBe(CLEAN);
    const row = await prisma.asset.findUniqueOrThrow({ where: { id: old.id } });
    expect(row.sizeBytes).toBe(Buffer.byteLength(CLEAN));
    expect(row.checksum).not.toBe("old");
    expect(await fine.read()).toBe(CLEAN);

    const again = await cli(["media", "clean-svg", "--json"]);
    expect(again.json().result).toEqual({ checked: 2, cleaned: [], failed: [] });
  });

  it("🔴 two files that clean to one keep their rows", async () => {
    const first = await stored("first", OLD);
    const second = await stored("second", OLD);
    expect((await cli(["media", "clean-svg", "--json"])).code).toBe(0);
    expect([await first.read(), await second.read()]).toEqual([CLEAN, CLEAN]);
    expect(await prisma.asset.count()).toBe(2);
  });

  it("🔴 names a file it cannot clean, leaves it, and exits 1", async () => {
    const broken = await stored("broken", '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>');
    const run = await cli(["media", "clean-svg", "--json"]);
    expect(run.code).toBe(1);
    expect(run.json().result).toMatchObject({ cleaned: [], failed: [{ assetId: broken.id }] });
    expect(await broken.read()).toContain("<g></svg>");
  });

  it("🔴 is refused while a storage migration runs", async () => {
    const old = await stored("old", OLD);
    await prisma.storageMigration.create({
      data: { source: "local", target: "s3", status: "RUNNING" },
    });
    expect((await cli(["media", "clean-svg", "--json"])).code).toBe(1);
    expect(await old.read()).toBe(OLD);
  });
});
