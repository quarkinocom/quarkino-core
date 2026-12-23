import { beforeEach, describe, expect, it } from "vitest";

/**
 * Whether an address may name a place (`services/geo/address-division.ts`), and
 * the text it reads from the place.
 *
 * Called directly, against the real database: every rule here is also reached
 * through `/me/addresses` (`test/endpoint/account/addresses.test.ts`), and this
 * file is where each rule's edges are, one refusal key at a time.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { plantDivisionTree, setAddressDepth } = await import("../helpers/division-tree.js");
const { checkAddressDivision, fillFromPlace } =
  await import("../../src/services/geo/address-division.js");

let tree: Awaited<ReturnType<typeof plantDivisionTree>>;

beforeEach(async () => {
  await resetDatabase();
  tree = await plantDivisionTree();
});

/** The message key a check refused with, or "ok". */
async function verdict(input: Parameters<typeof checkAddressDivision>[0]): Promise<string> {
  try {
    await checkAddressDivision(input);
    return "ok";
  } catch (error) {
    return (error as { messageKey?: string }).messageKey ?? String(error);
  }
}

describe("checkAddressDivision — the four rules", () => {
  it("an id the tree does not have", async () => {
    expect(await verdict({ divisionId: "no-such-place", countryCode: "IR" })).toBe("geo.not_found");
  });

  it("a place of another country", async () => {
    expect(await verdict({ divisionId: tree.lombardy.id, countryCode: "IR" })).toBe(
      "geo.outside_country",
    );
    // A country the tree has no node for cannot contain the place either.
    expect(await verdict({ divisionId: tree.tehran.id, countryCode: "FR" })).toBe(
      "geo.outside_country",
    );
  });

  it("a retired place, or one under a retired place, unless the address already names it", async () => {
    await prisma.division.update({ where: { id: tree.tehran.id }, data: { isActive: false } });
    expect(await verdict({ divisionId: tree.tehran.id, countryCode: "IR" })).toBe("geo.retired");
    // The neighbourhood is active, but its city is not: it left the form too.
    expect(await verdict({ divisionId: tree.tajrish.id, countryCode: "IR" })).toBe("geo.retired");
    // An address that already named it keeps it.
    expect(
      await verdict({ divisionId: tree.tehran.id, countryCode: "IR", current: tree.tehran.id }),
    ).toBe("ok");
  });

  it("the default depth is CITY: a province with cities is too shallow, one without is not", async () => {
    expect(await verdict({ divisionId: tree.tehranProvince.id, countryCode: "IR" })).toBe(
      "geo.too_shallow",
    );
    // Fars has nothing below it, so a customer there can never pick a city:
    // never a dead end.
    expect(await verdict({ divisionId: tree.fars.id, countryCode: "IR" })).toBe("ok");
    expect(await verdict({ divisionId: tree.tehran.id, countryCode: "IR" })).toBe("ok");
    expect(await verdict({ divisionId: tree.tajrish.id, countryCode: "IR" })).toBe("ok");
  });

  it("a retired child does not make its parent too shallow", async () => {
    await prisma.division.updateMany({
      where: { parentId: tree.tehranProvince.id },
      data: { isActive: false },
    });
    expect(await verdict({ divisionId: tree.tehranProvince.id, countryCode: "IR" })).toBe("ok");
  });

  it("the setting moves the requirement: PROVINCE accepts the province, NEIGHBOURHOOD refuses the city", async () => {
    await setAddressDepth("PROVINCE");
    expect(await verdict({ divisionId: tree.tehranProvince.id, countryCode: "IR" })).toBe("ok");
    await setAddressDepth("NEIGHBOURHOOD");
    expect(await verdict({ divisionId: tree.tehran.id, countryCode: "IR" })).toBe(
      "geo.too_shallow",
    );
    // Shemiran has no neighbourhoods, so it is as precise as it can be.
    expect(await verdict({ divisionId: tree.shemiran.id, countryCode: "IR" })).toBe("ok");
  });

  it("reads the province's ISO code and the city's name from above the place", async () => {
    const place = await checkAddressDivision({ divisionId: tree.tajrish.id, countryCode: "IR" });
    expect([place.province, place.city]).toEqual(["IR-23", "Tehran"]);
    const province = await checkAddressDivision({ divisionId: tree.fars.id, countryCode: "IR" });
    expect([province.province, province.city]).toEqual(["IR-07", null]);
  });
});

describe("fillFromPlace — checkout only fills, never refuses", () => {
  const base: {
    address1: string;
    zip: string;
    countryCode: string;
    city?: string | null;
    province?: string | null;
  } = { address1: "1 Street", zip: "11111", countryCode: "IR" };

  it("fills an empty city and province from the place", async () => {
    const filled = await fillFromPlace({ ...base, divisionId: tree.tajrish.id });
    expect([filled.city, filled.province]).toEqual(["Tehran", "IR-23"]);
  });

  it("keeps what the customer typed", async () => {
    const filled = await fillFromPlace({
      ...base,
      city: "Tehrān",
      province: "Tehran province",
      divisionId: tree.tajrish.id,
    });
    expect([filled.city, filled.province]).toEqual(["Tehrān", "Tehran province"]);
  });

  it("leaves the address as it was for a place of another country, or none", async () => {
    for (const divisionId of [tree.lombardy.id, "no-such-place"]) {
      const filled = await fillFromPlace({ ...base, divisionId });
      expect(filled.city, divisionId).toBeUndefined();
    }
  });

  it("a retired place still fills: a saved address must not stop a checkout", async () => {
    await prisma.division.update({ where: { id: tree.tehran.id }, data: { isActive: false } });
    const filled = await fillFromPlace({ ...base, divisionId: tree.tehran.id });
    expect(filled.city).toBe("Tehran");
  });
});
