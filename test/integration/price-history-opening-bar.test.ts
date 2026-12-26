import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { backfillOpeningBars } from "../../src/services/catalog/price-history-backfill.service.js";
import { foldPriceObservation } from "../../src/repositories/catalog/price-history.repository.js";

/**
 * The opening bar (M55 T55.1c, #556).
 *
 * Integration only: the whole of this task is which rows the sweep selects and
 * what the database does on a conflict, and neither has a unit-testable half.
 *
 * Every assertion is over the SPECIFIC bar the case is about — never a table
 * count — because thirteen triggers write to this database and a count cannot
 * tell "the backfill wrote nothing" from "something else wrote one".
 */

beforeAll(composeFirstParty);
beforeEach(resetDatabase);

const AT = new Date("2026-09-03T09:00:00.000Z");
const DAY = "2026-09-03";

async function seedProduct(slug: string, opts: { minorUnit?: number; currency?: string } = {}) {
  const currency = opts.currency ?? "EUR";
  await prisma.currency.upsert({
    where: { code: currency },
    create: {
      code: currency,
      name: currency,
      symbol: currency,
      minorUnit: opts.minorUnit ?? 2,
      isDefault: currency === "EUR",
    },
    update: {},
  });
  const type = await prisma.contentType.create({
    data: { key: `type_${slug}`, name: slug, kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
  return { entry, typeKey: type.key, currency };
}

function price(entryId: string, amountMinor: number, over: Record<string, unknown> = {}) {
  return prisma.entryPrice.create({
    data: { entryId, currencyCode: "EUR", amountMinor, ...over },
  });
}

function bars(entryId: string) {
  return prisma.entryPriceHistory.findMany({
    where: { entryId },
    orderBy: { currencyCode: "asc" },
  });
}

describe("M55 T55.1c — the opening bar", () => {
  it("opens a flat bar at the current price, dated NOW and not backdated (AC2)", async () => {
    const { entry } = await seedProduct("chair");
    await price(entry.id, 1200);

    const result = await backfillOpeningBars({ at: AT });

    expect(result).toMatchObject({ day: DAY, scanned: 1, written: 1, skipped: 0 });
    const [opened] = await bars(entry.id);
    expect(opened).toMatchObject({
      listOpenMinor: 1200,
      listHighMinor: 1200,
      listLowMinor: 1200,
      listCloseMinor: 1200,
      effectiveOpenMinor: 1200,
      effectiveCloseMinor: 1200,
      samples: 1,
    });
    // The instant the backfill ran, not the start of the day and not some
    // earlier date the price "probably" held. A bar claiming to have watched a
    // price before this code existed cannot be told from a real one afterwards.
    expect(opened?.firstObservedAt).toEqual(AT);
    expect(opened?.lastObservedAt).toEqual(AT);
  });

  it("is idempotent: a second run writes nothing and changes nothing (AC1)", async () => {
    const { entry } = await seedProduct("chair");
    await price(entry.id, 1200);

    const first = await backfillOpeningBars({ at: AT });
    const after = await bars(entry.id);

    // A LATER instant, because a second run at the identical instant could be
    // idempotent for the wrong reason — the close ties to the newcomer.
    const second = await backfillOpeningBars({ at: new Date("2026-09-03T17:00:00.000Z") });

    expect(first).toMatchObject({ written: 1, skipped: 0 });
    expect(second).toMatchObject({ written: 0, skipped: 1 });
    expect(await bars(entry.id)).toEqual(after);
  });

  it("leaves a bar that was really observed exactly as it is (AC4)", async () => {
    const { entry } = await seedProduct("chair");
    await price(entry.id, 1200);
    // A real morning: opened at 1500, moved to 900, now sitting at 1200.
    for (const [minor, hh] of [
      [1500, "08:00"],
      [900, "08:30"],
    ] as const) {
      await foldPriceObservation(prisma, {
        entryId: entry.id,
        currencyCode: "EUR",
        day: DAY,
        listMinor: minor,
        effectiveMinor: minor,
        at: new Date(`2026-09-03T${hh}:00.000Z`),
      });
    }

    const result = await backfillOpeningBars({ at: AT });

    // The ROW first, and the counts after. A count is one step removed from the
    // harm: it says the statement reported no insert, not that the figures
    // survived, and if it is asserted first it is the only thing a reader of a
    // failure ever sees. The message that has to appear is this one.
    const [observed] = await bars(entry.id);
    expect(
      observed,
      "the backfill overwrote a real observation — a derived figure outranked a watched one",
    ).toMatchObject({
      listOpenMinor: 1500,
      listHighMinor: 1500,
      listLowMinor: 900,
      listCloseMinor: 900,
      // Two, not three: a derived bar must not claim to be an observation.
      samples: 2,
    });
    expect(result).toMatchObject({ written: 0, skipped: 1 });
  });

  it("gives an entry with no price no bar at all (AC3)", async () => {
    const { entry } = await seedProduct("chair");
    const priced = await seedProduct("desk");
    await price(priced.entry.id, 900);

    const result = await backfillOpeningBars({ at: AT });

    expect(result).toMatchObject({ scanned: 1, written: 1 });
    expect(await bars(entry.id)).toEqual([]);
    expect(await bars(priced.entry.id)).toHaveLength(1);
  });

  it("skips a price-list row and a price staged to start later", async () => {
    const { entry } = await seedProduct("chair");
    const list = await prisma.priceList.create({
      data: { key: "wholesale", name: "Wholesale", currencyCode: "EUR" },
    });
    await price(entry.id, 800, { priceListId: list.id });
    await price(entry.id, 700, { validFrom: new Date("2099-01-01T00:00:00.000Z") });

    const result = await backfillOpeningBars({ at: AT });

    expect(result).toMatchObject({ scanned: 0, written: 0 });
    expect(await bars(entry.id)).toEqual([]);
  });

  it("opens the bar at the campaign-effective price, not only the authored one", async () => {
    const { entry, typeKey } = await seedProduct("chair");
    await price(entry.id, 1200);
    await prisma.campaign.create({
      data: {
        key: "summer",
        name: "Summer",
        discountKind: "PERCENT",
        value: 2500, // basis points — 25%
        scope: "CONTENT_TYPE",
        targets: [typeKey],
        isActive: true,
      },
    });

    await backfillOpeningBars({ at: AT });

    expect(await bars(entry.id)).toMatchObject([
      {
        listOpenMinor: 1200,
        listCloseMinor: 1200,
        effectiveOpenMinor: 900,
        effectiveCloseMinor: 900,
      },
    ]);
  });

  it("writes nothing on a dry run, and reports what it would have written (AC1)", async () => {
    const { entry } = await seedProduct("chair");
    await price(entry.id, 1200);

    const dry = await backfillOpeningBars({ at: AT, dryRun: true });

    expect(dry).toMatchObject({ dryRun: true, scanned: 1, written: 1, skipped: 0 });
    expect(await bars(entry.id), "a dry run wrote a row").toEqual([]);

    // And what it predicted is what the real run does — the two ask the same
    // query, so they cannot drift into disagreeing about the answer.
    const real = await backfillOpeningBars({ at: AT });
    expect(real).toMatchObject({ written: dry.written, skipped: dry.skipped });
  });

  it("reports a bar that already exists as skipped on a dry run too", async () => {
    const { entry } = await seedProduct("chair");
    await price(entry.id, 1200);
    await backfillOpeningBars({ at: AT });

    expect(await backfillOpeningBars({ at: AT, dryRun: true })).toMatchObject({
      written: 0,
      skipped: 1,
    });
  });

  it("walks the whole catalogue in pages, not in one query (AC5)", async () => {
    // Five priced entries and a batch size of two: three queries, and the last
    // page is short. An off-by-one in the cursor loses or repeats a row here,
    // which is the only failure mode paging has.
    const created: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const { entry } = await seedProduct(`item-${i}`);
      await price(entry.id, 1000 + i);
      created.push(entry.id);
    }

    const result = await backfillOpeningBars({ at: AT, batchSize: 2 });

    expect(result).toMatchObject({ scanned: 5, written: 5, skipped: 0 });
    for (const id of created) expect(await bars(id)).toHaveLength(1);
  });

  it("opens one bar per currency for an entry priced in two", async () => {
    const { entry } = await seedProduct("chair");
    await seedProduct("other", { currency: "JPY", minorUnit: 0 });
    await price(entry.id, 1200);
    await prisma.entryPrice.create({
      data: { entryId: entry.id, currencyCode: "JPY", amountMinor: 1500 },
    });

    await backfillOpeningBars({ at: AT });

    expect(await bars(entry.id)).toMatchObject([
      { currencyCode: "EUR", listCloseMinor: 1200 },
      { currencyCode: "JPY", listCloseMinor: 1500 },
    ]);
  });
});
