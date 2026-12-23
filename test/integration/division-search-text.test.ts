import { beforeEach, describe, expect, it } from "vitest";

/**
 * `divisions.search_text`: every name of a place, normalised, kept by triggers.
 *
 * The column is written by the database and never by the application, so every
 * writer keeps it current: the panel, the reference sync, a division pack, an
 * import, or a translation written by any route. These tests write through
 * Prisma directly, bypassing every service, because that is the writer a
 * service-level refresh would have missed.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");

beforeEach(async () => {
  await resetDatabase();
});

async function textOf(id: string): Promise<string> {
  const row = await prisma.division.findUniqueOrThrow({
    where: { id },
    select: { searchText: true },
  });
  return row.searchText;
}

async function place(name: string) {
  return prisma.division.create({ data: { name, level: "CITY", path: "/", depth: 0 } });
}

function nameIn(divisionId: string, locale: string, value: string) {
  return { entityType: "division", entityId: divisionId, field: "name", locale, value };
}

describe("division_search_normalise — one rule for the stored text and for a query", () => {
  const cases: [string, string, string][] = [
    ["an accent", "Tehrān", "tehran"],
    ["a capital with an accent", "ĀBĀDĀN", "abadan"],
    ["Arabic yeh and kaf", "كرمانشاهي", "کرمانشاهی"],
    ["alef maksura", "موسى", "موسی"],
    ["alef with madda", "آبادان", "ابادان"],
    ["alef with hamza", "أراك", "اراک"],
    ["heh with yeh above", "خانۀ", "خانه"],
    ["teh marbuta", "مدينة", "مدینه"],
    ["harakat", "تَهْران", "تهران"],
    ["a ZWNJ", "شاهین‌شهر", "شاهینشهر"],
    ["a space", "شاهین شهر", "شاهینشهر"],
    ["a tatweel", "تهـران", "تهران"],
    ["Persian digits", "منطقه ۱۲", "منطقه12"],
    ["Arabic-Indic digits", "منطقه ١٢", "منطقه12"],
    ["LIKE wildcards and a backslash", "a%b_c\\d", "abcd"],
    ["Arabic punctuation", "تهران، ایران؟", "تهرانایران"],
  ];

  it.each(cases)("folds %s", async (_what, input, expected) => {
    const [row] = await prisma.$queryRaw<{ out: string }[]>`
      SELECT division_search_normalise(${input}) AS out`;
    expect(row!.out).toBe(expected);
  });
});

describe("the triggers keep search_text current, whoever writes", () => {
  it("a new place carries its name, and a rename replaces it", async () => {
    const city = await place("Tehrān");
    expect(await textOf(city.id)).toBe("tehran");
    await prisma.division.update({ where: { id: city.id }, data: { name: "Shemiran" } });
    expect(await textOf(city.id)).toBe("shemiran");
  });

  it("a translated name is added, changed and removed with its translation row", async () => {
    const city = await place("Tehran");
    await prisma.translation.create({ data: nameIn(city.id, "fa", "تهران") });
    expect(await textOf(city.id)).toBe("tehran|تهران");

    await prisma.translation.updateMany({
      where: { entityType: "division", entityId: city.id, locale: "fa" },
      data: { value: "طهران" },
    });
    expect(await textOf(city.id)).toBe("tehran|طهران");

    await prisma.translation.deleteMany({ where: { entityType: "division", entityId: city.id } });
    expect(await textOf(city.id)).toBe("tehran");
  });

  it("an upsert, as the translation service writes, refreshes it on both branches", async () => {
    const city = await place("Rasht");
    const write = (value: string) =>
      prisma.translation.upsert({
        where: {
          entityType_entityId_field_locale: {
            entityType: "division",
            entityId: city.id,
            field: "name",
            locale: "fa",
          },
        },
        create: nameIn(city.id, "fa", value),
        update: { value },
      });
    await write("رشت");
    expect(await textOf(city.id)).toBe("rasht|رشت");
    await write("رشتِ");
    expect(await textOf(city.id)).toBe("rasht|رشت");
  });

  it("one statement writing many names refreshes every place it names", async () => {
    const a = await place("Qom");
    const b = await place("Kashan");
    await prisma.translation.createMany({
      data: [nameIn(a.id, "fa", "قم"), nameIn(b.id, "fa", "کاشان"), nameIn(b.id, "ar", "قاشان")],
    });
    expect(await textOf(a.id)).toBe("qom|قم");
    // Ordered by locale, so the text is the same however the names arrived.
    expect(await textOf(b.id)).toBe("kashan|قاشان|کاشان");
  });

  it("a translation of another kind of entity, or another field, changes nothing", async () => {
    const city = await place("Yazd");
    await prisma.translation.create({
      data: { entityType: "term", entityId: city.id, field: "name", locale: "fa", value: "یزد" },
    });
    await prisma.translation.create({
      data: { entityType: "division", entityId: city.id, field: "slug", locale: "fa", value: "x" },
    });
    expect(await textOf(city.id)).toBe("yazd");
  });

  it("a value written to the column by hand is replaced by the derived one", async () => {
    const city = await place("Tabriz");
    await prisma.division.update({ where: { id: city.id }, data: { searchText: "nonsense" } });
    expect(await textOf(city.id)).toBe("tabriz");
  });
});

describe("the trigram index serves a search", () => {
  it("a contains-search can be answered from divisions_search_text_trgm_idx", async () => {
    await place("Tehran");
    // A few rows make a sequential scan the cheaper plan, so it is switched off
    // for this transaction: the question is whether the index CAN serve the
    // predicate the repository writes, not which plan wins on an empty table.
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      return tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
        `EXPLAIN SELECT id FROM divisions
          WHERE search_text LIKE '%' || division_search_normalise('tehr') || '%'`,
      );
    });
    expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
      "divisions_search_text_trgm_idx",
    );
  });
});
