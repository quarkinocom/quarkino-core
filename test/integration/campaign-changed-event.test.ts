import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createCampaign, updateCampaign, deleteCampaign } =
  await import("../../src/repositories/catalog/campaign.repository.js");

await composeFirstParty();

/**
 * `commerce.campaign.changed`: an operator's change to a campaign, with the
 * window as it now stands, so a receiver that caches prices rebuilds at its
 * edges by its own clock. A window opening or closing writes nothing, and so
 * states nothing.
 */

const stated = () =>
  prisma.domainEventOutbox
    .findMany({ where: { eventKey: "commerce.campaign.changed" }, orderBy: { occurredAt: "asc" } })
    .then((rows) => rows.map((row) => row.payload));

beforeEach(async () => {
  await resetDatabase();
});

describe("commerce.campaign.changed", () => {
  it("is stated for a create, an update and a delete, with the window; not for a delete that found nothing", async () => {
    const startsAt = new Date("2027-03-20T00:00:00.000Z");
    const endsAt = new Date("2027-04-03T00:00:00.000Z");
    const made = await createCampaign({
      key: "spring",
      name: "Spring",
      discountKind: "PERCENT",
      value: 10,
      scope: "TERM",
      targets: ["term_1"],
      startsAt,
    });
    await updateCampaign(made.id, { endsAt, isActive: false });
    expect(await deleteCampaign(made.id)).toBe(true);
    expect(await deleteCampaign(made.id)).toBe(false);

    const base = { campaignId: made.id, key: "spring", scope: "TERM" };
    expect(await stated()).toEqual([
      { ...base, isActive: true, startsAt: startsAt.toISOString(), change: "created" },
      {
        ...base,
        isActive: false,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        change: "updated",
      },
      {
        ...base,
        isActive: false,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        change: "deleted",
      },
    ]);
  });
});
