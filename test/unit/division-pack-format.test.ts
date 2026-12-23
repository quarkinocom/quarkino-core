import { describe, expect, it } from "vitest";
import { checkPack, checkPacks, PackFormatError } from "../../src/services/geo/packs/format.js";
import { divisionPacks } from "../../src/services/geo/packs/registry.js";
import { fixturePack } from "../helpers/division-pack-fixture.js";

/**
 * A pack is refused before anything is written, with a message that names the
 * pack and the row, for each rule its format has (the proposal's §5.3).
 */

const rows = () => structuredClone(fixturePack().rows);

describe("a division pack's format", () => {
  it("every pack the image ships passes, in dependency order", () => {
    const packs = [...divisionPacks().values()];
    expect(packs.map((pack) => pack.key)).toEqual(["ir", "ir-tehran-neighbourhoods"]);
    const ir = packs[0]!;
    // The maintainer's decisions: 31 provinces by today's codes, a Persian name everywhere,
    // and where it came from recorded in the pack.
    expect(ir.rows.filter((row) => row.level === "PROVINCE")).toHaveLength(31);
    expect(new Set(ir.rows.filter((row) => row.iso).map((row) => row.iso)).size).toBe(31);
    expect(ir.rows.every((row) => row.names.fa && row.names.en)).toBe(true);
    expect(ir.license).toBe("CC0-1.0");
    expect(ir.sources[0]).toMatchObject({ name: "Wikidata", license: "CC0-1.0" });
    expect(ir.sources[0]!.queries?.length).toBeGreaterThan(0);
  });

  it("accepts the fixture", () => {
    expect(checkPack(fixturePack()).rows).toHaveLength(6);
  });

  const refusals: Array<[string, () => unknown, RegExp]> = [
    [
      "a licence not on the allow-list",
      () => fixturePack({ license: "proprietary" }),
      /licence proprietary/,
    ],
    [
      "CC-BY without an attribution",
      () => fixturePack({ license: "CC-BY-4.0" }),
      /needs an attribution/,
    ],
    ["no source", () => fixturePack({ sources: [] }), /names no source/],
    [
      "a source whose licence is not allowed",
      () => fixturePack({ sources: [{ name: "x", url: "y", retrieved: "z", license: "unknown" }] }),
      /every source/,
    ],
    ["a version that is not a date", () => fixturePack({ version: "1" }), /version is a date/],
    [
      "a row listed twice",
      () => fixturePack({ rows: [...rows(), rows()[2]!] }),
      /row wd:Q10 is listed twice/,
    ],
    [
      "a child before its parent",
      () => {
        const list = rows();
        return fixturePack({ rows: [list[2]!, ...list.filter((_, i) => i !== 2)] });
      },
      /row wd:Q10: its parent wd:Q1 is neither country:IR nor a row listed before it/,
    ],
    [
      "a city under a city",
      () =>
        fixturePack({
          rows: [
            ...rows(),
            { key: "wd:Q99", level: "CITY", parent: "wd:Q10", names: { en: "X", fa: "ایکس" } },
          ],
        }),
      /row wd:Q99: a CITY cannot sit under a place at its own depth/,
    ],
    [
      "an Iranian place without a Persian name",
      () =>
        fixturePack({
          rows: [...rows(), { key: "wd:Q99", level: "CITY", parent: "wd:Q1", names: { en: "X" } }],
        }),
      /row wd:Q99 has no fa name/,
    ],
    [
      "a place without an English name",
      () =>
        fixturePack({
          rows: [
            ...rows(),
            { key: "wd:Q99", level: "CITY", parent: "wd:Q1", names: { fa: "ایکس" } },
          ],
        }),
      /row wd:Q99 has no English name/,
    ],
    [
      "a level the pack does not declare",
      () => fixturePack({ levels: ["PROVINCE", "CITY"] }),
      /row wd:Q20: level NEIGHBOURHOOD is not one of the pack's levels/,
    ],
    [
      "an ISO code on a city",
      () =>
        fixturePack({
          rows: [
            ...rows(),
            {
              key: "wd:Q99",
              level: "CITY",
              parent: "wd:Q1",
              iso: "IR-99",
              names: { en: "X", fa: "ایکس" },
            },
          ],
        }),
      /row wd:Q99: an ISO code is a province's/,
    ],
    [
      "a key that is neither Wikidata nor GeoNames",
      () => fixturePack({ rows: [{ ...rows()[0]!, key: "custom:x" }] }),
      /key custom:x is not wd:Q<n> or gn:<n>/,
    ],
    [
      "a latitude out of range",
      () =>
        fixturePack({
          rows: [
            ...rows(),
            {
              key: "wd:Q99",
              level: "CITY",
              parent: "wd:Q1",
              lat: 91,
              names: { en: "X", fa: "ایکس" },
            },
          ],
        }),
      /row wd:Q99: lat is out of range/,
    ],
  ];

  for (const [what, pack, message] of refusals) {
    it(`refuses ${what}, naming it`, () => {
      expect(() => checkPack(pack())).toThrow(PackFormatError);
      expect(() => checkPack(pack())).toThrow(message);
    });
  }

  it("resolves a parent in a required pack, and refuses a requirement that is missing or foreign", () => {
    const base = fixturePack();
    const deeper = fixturePack({
      key: "test-ir-deeper",
      requires: ["test-ir"],
      levels: ["NEIGHBOURHOOD"],
      rows: [
        {
          key: "wd:Q30",
          level: "NEIGHBOURHOOD",
          parent: "wd:Q11",
          names: { en: "Darband", fa: "دربند" },
        },
      ],
    });
    // Listed before what it needs: still applied in dependency order.
    expect(checkPacks([deeper, base]).map((pack) => pack.key)).toEqual([
      "test-ir",
      "test-ir-deeper",
    ]);
    expect(() => checkPacks([deeper])).toThrow(/requires "test-ir", which is not there/);
    expect(() => checkPacks([{ ...deeper, country: "IT" }, base])).toThrow(/of another country/);
    expect(() => checkPacks([base, base])).toThrow(/is there twice/);
  });
});
