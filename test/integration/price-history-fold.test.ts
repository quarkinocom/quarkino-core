import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { foldPriceObservation } from "../../src/repositories/catalog/price-history.repository.js";
import {
  observePrice,
  samplePricesForDay,
} from "../../src/services/catalog/price-history.service.js";

/**
 * The fold, against the database that implements it (M55 T55.1b, #556).
 *
 * The merge is one `INSERT … ON CONFLICT DO UPDATE` and it is deliberately not
 * duplicated in TypeScript, so this is where its arithmetic is specified. Every
 * assertion is over the SPECIFIC bar the case wrote — never a table count —
 * because this database has thirteen triggers and five of them fire on DELETE.
 */

beforeAll(composeFirstParty);
beforeEach(resetDatabase);

const DAY = "2026-09-03";
const at = (hhmm: string) => new Date(`2026-09-03T${hhmm}:00.000Z`);

async function seedProduct(slug = "chair", currency = "EUR", minorUnit = 2) {
  await prisma.currency.upsert({
    where: { code: currency },
    create: { code: currency, name: currency, symbol: currency, minorUnit, isDefault: true },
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

function bar(entryId: string) {
  return prisma.entryPriceHistory.findFirstOrThrow({ where: { entryId } });
}

describe("M55 T55.1b — one observation at a time", () => {
  it("opens a bar with every figure the same, and one sample (AC1)", async () => {
    const { entry } = await seedProduct();
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 1200,
      at: at("09:00"),
    });

    expect(await bar(entry.id)).toMatchObject({
      listOpenMinor: 1200,
      listHighMinor: 1200,
      listLowMinor: 1200,
      listCloseMinor: 1200,
      samples: 1,
    });
  });

  it("moves the close and the low but never the open (AC2)", async () => {
    const { entry } = await seedProduct();
    for (const [minor, hhmm] of [
      [1200, "09:00"],
      [900, "14:00"],
    ] as const) {
      await foldPriceObservation(prisma, {
        entryId: entry.id,
        currencyCode: "EUR",
        day: DAY,
        listMinor: minor,
        effectiveMinor: minor,
        at: at(hhmm),
      });
    }

    expect(await bar(entry.id)).toMatchObject({
      listOpenMinor: 1200,
      listHighMinor: 1200,
      listLowMinor: 900,
      listCloseMinor: 900,
      samples: 2,
    });
  });

  it("is idempotent in the figures and honest about the count (AC3)", async () => {
    const { entry } = await seedProduct();
    const observation = {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 1100,
      at: at("09:00"),
    };
    await foldPriceObservation(prisma, observation);
    const first = await bar(entry.id);
    await foldPriceObservation(prisma, observation);
    const second = await bar(entry.id);

    // Every figure identical; only the sample count moved. `samples` is the one
    // column that SHOULD move, because a second observation did happen.
    const figures = (row: typeof first) => ({
      listOpenMinor: row.listOpenMinor,
      listHighMinor: row.listHighMinor,
      listLowMinor: row.listLowMinor,
      listCloseMinor: row.listCloseMinor,
      effectiveOpenMinor: row.effectiveOpenMinor,
      effectiveHighMinor: row.effectiveHighMinor,
      effectiveLowMinor: row.effectiveLowMinor,
      effectiveCloseMinor: row.effectiveCloseMinor,
    });
    expect(figures(second)).toEqual(figures(first));
    expect(second.samples).toBe(2);
  });

  it("keeps a price that moved and moved back visible in the low (AC4)", async () => {
    // THE case a sampler-only design loses. By the time any sampler looked, the
    // price would be 1200 again and the 900 would exist nowhere.
    const { entry } = await seedProduct();
    for (const [minor, hhmm] of [
      [1200, "09:00"],
      [900, "12:00"],
      [1200, "17:00"],
    ] as const) {
      await foldPriceObservation(prisma, {
        entryId: entry.id,
        currencyCode: "EUR",
        day: DAY,
        listMinor: minor,
        effectiveMinor: minor,
        at: at(hhmm),
      });
    }

    expect(await bar(entry.id)).toMatchObject({
      listOpenMinor: 1200,
      listHighMinor: 1200,
      listLowMinor: 900,
      listCloseMinor: 1200,
      samples: 3,
    });
  });

  it("lets an earlier observation claim the open without touching the close", async () => {
    const { entry } = await seedProduct();
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 900,
      effectiveMinor: 900,
      at: at("14:00"),
    });
    // Arrives late, describes the morning.
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 1200,
      at: at("09:00"),
    });

    const row = await bar(entry.id);
    expect(row.listOpenMinor).toBe(1200);
    expect(row.listCloseMinor).toBe(900);
    expect(row.listHighMinor).toBe(1200);
  });

  it("keeps the two series apart: a campaign moves effective and not list (AC5)", async () => {
    const { entry } = await seedProduct();
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 1200,
      at: at("08:00"),
    });
    // Nine o'clock: a 25% campaign opens. Nobody wrote a price.
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 900,
      at: at("09:00"),
    });

    const row = await bar(entry.id);
    expect(row.listLowMinor, "the authored price did not move").toBe(1200);
    expect(row.effectiveLowMinor, "what a visitor was quoted did").toBe(900);
    expect(row.effectiveCloseMinor).toBe(900);
    expect(row.listCloseMinor).toBe(1200);
  });

  it("keeps a bar per currency and converts nothing (AC6)", async () => {
    const { entry } = await seedProduct();
    await prisma.currency.create({
      data: { code: "JPY", name: "Yen", symbol: "¥", minorUnit: 0 },
    });
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 1200,
      at: at("09:00"),
    });
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "JPY",
      day: DAY,
      listMinor: 18000,
      effectiveMinor: 18000,
      at: at("09:00"),
    });

    const bars = await prisma.entryPriceHistory.findMany({
      where: { entryId: entry.id },
      orderBy: { currencyCode: "asc" },
    });
    expect(bars.map((b) => [b.currencyCode, b.listCloseMinor])).toEqual([
      ["EUR", 1200],
      ["JPY", 18000],
    ]);
  });
});

describe("M55 T55.1b — two writers on one day (AC13)", () => {
  it("loses no observation when two folds race on the same bar", async () => {
    const { entry } = await seedProduct();

    // The recipe the lane contract prescribes for a guard that rests on a
    // unique index: an OPEN transaction holds the row, and the second writer's
    // own statement blocks on it. `Promise.all` over two service calls would
    // serialise on the connection pool and prove nothing.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const holder = prisma.$transaction(
      async (tx) => {
        await foldPriceObservation(tx, {
          entryId: entry.id,
          currencyCode: "EUR",
          day: DAY,
          listMinor: 1500,
          effectiveMinor: 1500,
          at: at("09:00"),
        });
        await gate;
      },
      { timeout: 20_000 },
    );

    // Let the holder's insert land before the contender starts.
    await new Promise((resolve) => setTimeout(resolve, 250));

    let contenderDone = false;
    const contender = foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: "EUR",
      day: DAY,
      listMinor: 1200,
      effectiveMinor: 1200,
      at: at("10:00"),
    }).then((rows) => {
      contenderDone = true;
      return rows;
    });

    // The premise, asserted before the behaviour: the contender must actually
    // be BLOCKED. If it has already finished, the two writes never overlapped
    // and everything below would pass vacuously.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(contenderDone, "the second fold did not block — the race never happened").toBe(false);

    release();
    await holder;
    await contender;

    const row = await bar(entry.id);

    /*
     * BOTH observations must be in the bar, and `samples` is asserted FIRST
     * because it is the only figure that names the actual failure.
     *
     * This was written the other way round and the sabotage corrected it. The
     * break replaced the statement with a read-then-write, and the losing
     * writer was the CONTENDER, not the holder: its `SELECT` saw no row (the
     * holder's insert was uncommitted), so it took the insert branch, blocked
     * on the unique index, and then `DO NOTHING` — its 1200 vanished entirely
     * while the high stayed 1500. So the assertion labelled "the higher
     * observation was lost" PASSED against the broken code, and the test only
     * went red two lines later on a low it said nothing about.
     *
     * That is the lane contract's fifth shape exactly: the break failed the
     * test, but not the assertion that appeared to be testing it. `samples`
     * cannot be satisfied by either writer alone, so it fails whichever one is
     * dropped and says so.
     */
    expect(row.samples, "one of the two folds left no trace in the bar").toBe(2);
    expect(row.listHighMinor, "the holder's observation was lost").toBe(1500);
    expect(row.listLowMinor, "the contender's observation was lost").toBe(1200);
    expect(row.listCloseMinor, "the later observation did not take the close").toBe(1200);
  });
});

describe("M55 T55.1b — the fold commits with the write, or not at all (AC9, AC12)", () => {
  it("leaves no bar behind when the surrounding transaction rolls back", async () => {
    const { entry } = await seedProduct();

    await expect(
      prisma.$transaction(async (tx) => {
        await foldPriceObservation(tx, {
          entryId: entry.id,
          currencyCode: "EUR",
          day: DAY,
          listMinor: 1200,
          effectiveMinor: 1200,
          at: at("09:00"),
        });
        throw new Error("the price write failed after the fold");
      }),
    ).rejects.toThrow("the price write failed after the fold");

    // Over THIS entry's rows. A global count would be the wrong instrument even
    // here: `entries_search_vector_trg` fires on the entry insert above.
    expect(await prisma.entryPriceHistory.findMany({ where: { entryId: entry.id } })).toEqual([]);
  });
});

describe("M55 T55.1b — observing a real price", () => {
  it("records the authored amount and the campaign price together (AC5)", async () => {
    const { entry, typeKey } = await seedProduct();
    await prisma.campaign.create({
      data: {
        key: "autumn",
        name: "Autumn",
        discountKind: "PERCENT",
        value: 2500,
        scope: "CONTENT_TYPE",
        targets: [typeKey],
        isActive: true,
      },
    });

    await observePrice(
      prisma,
      { entryId: entry.id, currencyCode: "EUR", listMinor: 1200, at: at("09:00") },
      "UTC",
    );

    const row = await bar(entry.id);
    expect(row.listCloseMinor).toBe(1200);
    expect(row.effectiveCloseMinor).toBe(900);
  });

  it("records the authored amount unchanged when no campaign is in force", async () => {
    const { entry } = await seedProduct();
    await observePrice(
      prisma,
      { entryId: entry.id, currencyCode: "EUR", listMinor: 1200, at: at("09:00") },
      "UTC",
    );
    const row = await bar(entry.id);
    expect(row.effectiveCloseMinor).toBe(1200);
  });
});

describe("M55 T55.1b — the daily sample", () => {
  async function priceIt(entryId: string, amountMinor: number, extra = {}) {
    return prisma.entryPrice.create({
      data: { entryId, currencyCode: "EUR", amountMinor, ...extra },
    });
  }

  it("folds a bar for a priced entry nobody touched (AC8)", async () => {
    const { entry } = await seedProduct();
    await priceIt(entry.id, 1200);

    const report = await samplePricesForDay(at("09:00"));
    expect(report.observed).toBe(1);
    expect(await bar(entry.id)).toMatchObject({ listCloseMinor: 1200, samples: 1 });
  });

  it("changes nothing but the sample count when run twice (AC8)", async () => {
    const { entry } = await seedProduct();
    await priceIt(entry.id, 1200);
    await samplePricesForDay(at("09:00"));
    await samplePricesForDay(at("10:00"));

    const row = await bar(entry.id);
    expect(row.listOpenMinor).toBe(1200);
    expect(row.listHighMinor).toBe(1200);
    expect(row.listLowMinor).toBe(1200);
    expect(row.listCloseMinor).toBe(1200);
    expect(row.samples).toBe(2);
  });

  it("writes no bar for an entry with no price (AC10)", async () => {
    const { entry } = await seedProduct();
    const report = await samplePricesForDay(at("09:00"));
    expect(report.observed).toBe(0);
    expect(await prisma.entryPriceHistory.findMany({ where: { entryId: entry.id } })).toEqual([]);
  });

  it("ignores a price staged to start later, and one that has ended", async () => {
    // A staged price is not what the shop is charging, and recording it as
    // today's close would put next week's number on this week's chart.
    const { entry } = await seedProduct("future");
    await priceIt(entry.id, 1200, { validFrom: new Date("2026-10-01T00:00:00.000Z") });

    const other = await seedProduct("expired");
    await prisma.entryPrice.create({
      data: {
        entryId: other.entry.id,
        currencyCode: "EUR",
        amountMinor: 900,
        validTo: new Date("2026-09-01T00:00:00.000Z"),
      },
    });

    const report = await samplePricesForDay(at("09:00"));
    expect(report.observed).toBe(0);
  });

  it("ignores a price-list row and a per-unit row — only the public price is a bar", async () => {
    // D-1's dimensionality, enforced where the sampler reads rather than
    // trusted downstream.
    const { entry } = await seedProduct("listed");
    const list = await prisma.priceList.create({
      data: { key: "wholesale", name: "Wholesale", currencyCode: "EUR" },
    });
    await priceIt(entry.id, 1000, { priceListId: list.id });

    const report = await samplePricesForDay(at("09:00"));
    expect(report.observed).toBe(0);
    expect(await prisma.entryPriceHistory.findMany({ where: { entryId: entry.id } })).toEqual([]);
  });
});
