import type { DivisionPack } from "../../src/services/geo/packs/format.js";

/** A small pack of two Iranian provinces, three cities and a neighbourhood. */
export function fixturePack(overrides: Partial<DivisionPack> = {}): DivisionPack {
  return {
    formatVersion: 1,
    key: "test-ir",
    version: "2027.1.1",
    title: { en: "Test: Iran", fa: "آزمون: ایران" },
    description: { en: "A fixture." },
    country: "IR",
    levels: ["PROVINCE", "CITY", "NEIGHBOURHOOD"],
    requires: [],
    license: "CC0-1.0",
    attribution: null,
    generatedBy: "test/helpers/division-packs.ts",
    sources: [
      {
        name: "Wikidata",
        license: "CC0-1.0",
        url: "https://www.wikidata.org/",
        retrieved: "2027-01-01",
      },
    ],
    rows: [
      {
        key: "wd:Q1",
        level: "PROVINCE",
        parent: "country:IR",
        iso: "IR-23",
        names: { en: "Tehran", fa: "تهران" },
      },
      {
        key: "wd:Q2",
        level: "PROVINCE",
        parent: "country:IR",
        iso: "IR-07",
        names: { en: "Fars", fa: "فارس" },
      },
      {
        key: "wd:Q10",
        level: "CITY",
        parent: "wd:Q1",
        names: { en: "Tehran", fa: "تهران" },
        lat: 35.6892,
        lng: 51.389,
      },
      { key: "wd:Q11", level: "CITY", parent: "wd:Q1", names: { en: "Shemiran", fa: "شمیران" } },
      { key: "wd:Q12", level: "CITY", parent: "wd:Q2", names: { en: "Shiraz", fa: "شیراز" } },
      {
        key: "wd:Q20",
        level: "NEIGHBOURHOOD",
        parent: "wd:Q10",
        names: { en: "Tajrish", fa: "تجریش" },
      },
    ],
    ...overrides,
  };
}
