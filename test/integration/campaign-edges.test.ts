import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createCampaign, updateCampaign, deleteCampaign, tellCampaignEdges } =
  await import("../../src/repositories/catalog/campaign.repository.js");

await composeFirstParty();

/**
 * `commerce.campaign.started` and `commerce.campaign.ended` (#295, D-016): what
 * became true of a campaign, whether the clock did it or an operator. The
 * clock is `tellCampaignEdges(now)`, the worker's run of each minute.
 */

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE);

const told = async () =>
  (
    await prisma.domainEventOutbox.findMany({
      where: { eventKey: { in: ["commerce.campaign.started", "commerce.campaign.ended"] } },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    })
  ).map((row) => [row.eventKey.split(".").pop(), (row.payload as { key: string }).key]);

const campaign = (key: string, window: Record<string, unknown> = {}) =>
  createCampaign({ key, name: key, discountKind: "PERCENT", value: 10, scope: "ALL", ...window });

beforeEach(async () => {
  await resetDatabase();
});

describe("the clock", () => {
  it("🔴 each edge is told once, by the first run after it, with the window", async () => {
    const window = { startsAt: at(10), endsAt: at(20) };
    const made = await campaign("spring", window);
    expect(await tellCampaignEdges(at(9))).toBe(0);
    expect(await tellCampaignEdges(at(11))).toBe(1);
    expect(await tellCampaignEdges(at(12))).toBe(0);
    expect(await tellCampaignEdges(at(21))).toBe(1);
    expect(await tellCampaignEdges(at(22))).toBe(0);
    expect(await told()).toEqual([
      ["started", "spring"],
      ["ended", "spring"],
    ]);
    const [first] = await prisma.domainEventOutbox.findMany({
      where: { eventKey: "commerce.campaign.started" },
    });
    expect(first!.payload).toEqual({
      campaignId: made.id,
      key: "spring",
      scope: "ALL",
      startsAt: window.startsAt.toISOString(),
      endsAt: window.endsAt.toISOString(),
    });
    // The telling is not an operator's change.
    const row = await prisma.campaign.findUniqueOrThrow({ where: { id: made.id } });
    expect(row.updatedAt).toEqual(made.updatedAt);
  });

  it("a window that opened and closed with nobody running it is told late, both edges, once", async () => {
    await campaign("flash", { startsAt: at(10), endsAt: at(12) });
    expect(await tellCampaignEdges(at(60))).toBe(2);
    expect(await tellCampaignEdges(at(61))).toBe(0);
    expect(await told()).toEqual([
      ["started", "flash"],
      ["ended", "flash"],
    ]);
  });

  it("nothing for one that is off, or was made with its window already over", async () => {
    await campaign("off", { isActive: false, startsAt: at(10), endsAt: at(20) });
    await campaign("past", { startsAt: at(-20), endsAt: at(-10) });
    expect(await tellCampaignEdges(at(11))).toBe(0);
    expect(await tellCampaignEdges(at(30))).toBe(0);
    expect(await told()).toEqual([]);
  });

  it("two runs at one moment tell it once", async () => {
    await campaign("race", { startsAt: at(10) });
    await Promise.all([tellCampaignEdges(at(11)), tellCampaignEdges(at(11))]);
    expect(await told()).toEqual([["started", "race"]]);
  });
});

describe("🔴 an operator's change across an edge states what became true, with the change", () => {
  it("made running, moved to later, moved back, ended early", async () => {
    const { id } = await campaign("sale");
    expect(await told()).toEqual([["started", "sale"]]);
    // A new end while it runs is no news.
    await updateCampaign(id, { endsAt: at(60) });
    expect(await told()).toHaveLength(1);
    await updateCampaign(id, { startsAt: at(30) });
    await updateCampaign(id, { startsAt: at(-30) });
    await updateCampaign(id, { endsAt: at(-1) });
    expect(await told()).toEqual([
      ["started", "sale"],
      ["ended", "sale"],
      ["started", "sale"],
      ["ended", "sale"],
    ]);
    expect(await tellCampaignEdges()).toBe(0);
  });

  it("switched off, switched on, and deleted while it runs", async () => {
    const { id } = await campaign("sale");
    await updateCampaign(id, { isActive: false });
    await updateCampaign(id, { isActive: true });
    await deleteCampaign(id);
    expect((await told()).map(([what]) => what)).toEqual(["started", "ended", "started", "ended"]);

    const later = await campaign("later", { startsAt: at(30) });
    await deleteCampaign(later.id);
    expect(await told()).toHaveLength(4);
  });
});
