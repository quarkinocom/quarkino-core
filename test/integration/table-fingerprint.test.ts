import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { changedTables, tableDigests, REBUILT_ON_A_TIMER } =
  await import("../helpers/table-fingerprint.js");
const { flushSitemapRegeneration } = await import("../../src/services/seo/sitemap/shards.js");

/**
 * The digests every "nothing was written" assertion reads (M71 T71.8), and the
 * one table they leave out.
 *
 * The M72 gate's run failed the showcase recipe's apply-then-remove on
 * `sitemap_shards` under load, and it passed alone three times out of three.
 * The sitemap is rebuilt 30 seconds after a content write, on a timer held by
 * the module, so a rebuild an earlier test asked for fired inside that test's
 * comparison. Waiting for load to reproduce it would be a delay standing in for
 * an interleaving: here the rebuild is run, at once, between the two digests.
 */

beforeEach(async () => {
  await resetDatabase();
});

describe("a digest pair reads writes, not timers", () => {
  it("does not read a sitemap rebuild between the two digests as a write", async () => {
    const before = await tableDigests(prisma);
    // What the debounce timer does when it fires: render and store the shards.
    await flushSitemapRegeneration();
    expect(await prisma.sitemapShard.count()).toBeGreaterThan(0);
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
  });

  it("still reads every other write, next to one", async () => {
    const before = await tableDigests(prisma);
    await flushSitemapRegeneration();
    await prisma.setting.create({
      data: {
        key: "fingerprint_probe",
        group: "general",
        label: "Probe",
        type: "TEXT",
        value: "x",
      },
    });
    expect(changedTables(before, await tableDigests(prisma))).toEqual(["settings"]);
  });

  it("leaves out only what it names, each with its reason", async () => {
    expect(Object.keys(REBUILT_ON_A_TIMER)).toEqual(["sitemap_shards"]);
    const digests = await tableDigests(prisma);
    expect(digests.has("sitemap_shards")).toBe(false);
    // Every other table is still there to be compared.
    expect(digests.has("entries")).toBe(true);
    expect(digests.has("settings")).toBe(true);
  });
});
