import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The price-history table against a real Postgres (M55 T55.1a, #556).
 *
 * Three properties, and each is one the schema alone cannot demonstrate: that
 * the uniqueness makes a second write an UPDATE rather than a second bar, that
 * a currency with no decimal places is stored exactly, and that a deleted entry
 * takes its series with it.
 *
 * The cascade case asserts over the SPECIFIC row rather than over a count,
 * because deleting an `entries` row fires `entries_drop_user_relations`, which
 * WRITES. A count is the wrong instrument wherever anything other than the code
 * under test touches the tables in play — and this database has thirteen
 * triggers, five of them on DELETE, not the four the older documents claimed.
 */

beforeEach(resetDatabase);

const DAY = new Date("2026-09-03T00:00:00.000Z");

async function makeCurrency(code: string, minorUnit: number) {
  return prisma.currency.create({
    data: { code, name: code, symbol: code, minorUnit, isDefault: code === "EUR" },
  });
}

async function makeEntry(slug: string) {
  const type = await prisma.contentType.create({
    data: { key: `type_${slug}`, name: slug, kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
}

/** A bar with every figure the same — the shape a first observation produces. */
function flatBar(entryId: string, currencyCode: string, minor: number) {
  return {
    entryId,
    currencyCode,
    day: DAY,
    listOpenMinor: minor,
    listHighMinor: minor,
    listLowMinor: minor,
    listCloseMinor: minor,
    effectiveOpenMinor: minor,
    effectiveHighMinor: minor,
    effectiveLowMinor: minor,
    effectiveCloseMinor: minor,
    samples: 1,
    firstObservedAt: DAY,
    lastObservedAt: DAY,
  };
}

describe("M55 T55.1a — one bar per entry, per currency, per day", () => {
  it("makes a second write for the same day an update, not a second bar (AC1)", async () => {
    await makeCurrency("EUR", 2);
    const entry = await makeEntry("chair");
    const where = {
      entryId_currencyCode_day: { entryId: entry.id, currencyCode: "EUR", day: DAY },
    };

    await prisma.entryPriceHistory.upsert({
      where,
      create: flatBar(entry.id, "EUR", 1200),
      update: {},
    });
    await prisma.entryPriceHistory.upsert({
      where,
      create: flatBar(entry.id, "EUR", 1200),
      // The fold's shape: widen the extremes, move the close, count the sample.
      update: { listLowMinor: 900, listCloseMinor: 900, samples: { increment: 1 } },
    });

    // Over this entry's own rows, not over the table: the assertion has to be
    // about what the fold did, and nothing else here writes these rows.
    const bars = await prisma.entryPriceHistory.findMany({ where: { entryId: entry.id } });
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({
      listOpenMinor: 1200,
      listHighMinor: 1200,
      listLowMinor: 900,
      listCloseMinor: 900,
      samples: 2,
    });
  });

  it("refuses a duplicate outright when it is inserted rather than upserted (AC1)", async () => {
    await makeCurrency("EUR", 2);
    const entry = await makeEntry("desk");
    await prisma.entryPriceHistory.create({ data: flatBar(entry.id, "EUR", 1200) });
    // The constraint is what the fold rests on, so it is asserted directly
    // rather than inferred from the upsert above behaving well.
    await expect(
      prisma.entryPriceHistory.create({ data: flatBar(entry.id, "EUR", 1500) }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("keeps one bar per currency for the same entry and day", async () => {
    await makeCurrency("EUR", 2);
    await makeCurrency("JPY", 0);
    const entry = await makeEntry("lamp");
    await prisma.entryPriceHistory.create({ data: flatBar(entry.id, "EUR", 12000) });
    await prisma.entryPriceHistory.create({ data: flatBar(entry.id, "JPY", 18000) });

    const bars = await prisma.entryPriceHistory.findMany({
      where: { entryId: entry.id },
      orderBy: { currencyCode: "asc" },
    });
    expect(bars.map((b) => b.currencyCode)).toEqual(["EUR", "JPY"]);
  });

  it("stores a zero-decimal currency exactly, with no assumption of cents (AC9)", async () => {
    await makeCurrency("JPY", 0);
    const entry = await makeEntry("kettle");
    // ¥18,000 is 18000 minor units in a currency with no decimal places. A
    // reader that assumed two would render it as ¥180.
    await prisma.entryPriceHistory.create({ data: flatBar(entry.id, "JPY", 18000) });

    const bar = await prisma.entryPriceHistory.findFirstOrThrow({
      where: { entryId: entry.id },
    });
    expect(bar.listCloseMinor).toBe(18000);
    expect(bar.effectiveCloseMinor).toBe(18000);
    const currency = await prisma.currency.findUniqueOrThrow({ where: { code: "JPY" } });
    expect(currency.minorUnit).toBe(0);
  });
});

describe("M55 T55.1a — the series belongs to the entry", () => {
  it("goes when the entry goes, and leaves the neighbour's series alone (AC10)", async () => {
    await makeCurrency("EUR", 2);
    const doomed = await makeEntry("doomed");
    const survivor = await makeEntry("survivor");
    await prisma.entryPriceHistory.create({ data: flatBar(doomed.id, "EUR", 1200) });
    await prisma.entryPriceHistory.create({ data: flatBar(survivor.id, "EUR", 3400) });

    await prisma.entry.delete({ where: { id: doomed.id } });

    expect(await prisma.entryPriceHistory.findMany({ where: { entryId: doomed.id } })).toEqual([]);
    const kept = await prisma.entryPriceHistory.findMany({ where: { entryId: survivor.id } });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.listCloseMinor).toBe(3400);
  });

  it("refuses to let a currency be deleted out from under a series", async () => {
    await makeCurrency("EUR", 2);
    const entry = await makeEntry("stool");
    await prisma.entryPriceHistory.create({ data: flatBar(entry.id, "EUR", 1200) });

    // `Restrict`, matching `EntryPrice`: a bar denominated in a currency the
    // instance has forgotten is a number with no unit, which is worse than a
    // refused delete.
    await expect(prisma.currency.delete({ where: { code: "EUR" } })).rejects.toMatchObject({
      code: "P2003",
    });
  });
});
