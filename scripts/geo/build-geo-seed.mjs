#!/usr/bin/env node
/**
 * Build the vendored geography extract the seed loads (M54 T54.9).
 *
 * ## Why the data is VENDORED rather than imported at seed time
 *
 * #711: the previous source, `country-state-city`, is GPL-3.0 and sat in
 * `dependencies` — the only copyleft runtime dependency in the tree — while the
 * programme's stated direction is that an instance is handed to a client, which
 * is distribution. The owner chose option 3: source the data from an explicitly
 * permissive dataset and drop the dependency.
 *
 * Vendoring is what makes "drop the dependency" true rather than moved. The
 * generators below are `devDependencies`; the seed imports NOTHING but the JSON
 * this script writes, so a production image installs neither of them and a
 * client receives a data file rather than a library.
 *
 * The alternative — importing the MIT packages directly from the seed — would
 * have left a runtime dependency on somebody else's release cadence for data
 * that changes about once a year, and would have made the extract impossible to
 * review in a diff.
 *
 * ## Sources, and their licences as read from the installed packages
 *
 *  - `countries-list` — MIT (node_modules/countries-list/LICENSE). Continents
 *    and ISO 3166-1 alpha-2 countries, each with its continent.
 *  - `country-region-data` — MIT (node_modules/country-region-data/LICENSE.txt).
 *    First-level subdivisions with their ISO 3166-2 sub-parts.
 *
 * Run: `node scripts/geo/build-geo-seed.mjs`
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { continents, countries } = require("countries-list");
const regionData = require("country-region-data");

/**
 * The package's own manifest, read off disk.
 *
 * `require("countries-list/package.json")` is refused by that package's
 * `exports` map — and reading the file is the better shape anyway: the version
 * and the LICENCE recorded in the provenance block come from the package that
 * is actually installed, not from a field somebody could have edited here.
 */
function manifest(name) {
  return JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8"));
}

const clPkg = manifest("countries-list");
const crPkg = manifest("country-region-data");

/**
 * The countries whose FIRST-LEVEL SUBDIVISIONS are seeded (D54.6).
 *
 * The tree is seeded by shipping footprint, not by completeness: continents and
 * countries are complete, and the province tier covers where the shop actually
 * ships. Everything below a province is an operator action through the admin
 * surface, which is why T54.4 exists.
 *
 * The EU 27 because EU-free shipping is a binding client rule, plus the
 * non-EU destinations the programme names. Extending it is one entry here and
 * a re-run of this script — deliberately a decision somebody makes rather than
 * a default that quietly loads a hundred thousand rows.
 */
const SUBDIVISION_FOOTPRINT = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  // Non-EU destinations this programme serves.
  "GB",
  "CH",
  "NO",
  "US",
  "CA",
  "AE",
  "TR",
  "IR",
];

/**
 * ISO 3166-2 codes the upstream package still has in an older edition, mapped
 * to today's, per country: `{ upstream part: current part }`.
 *
 * Iran's codes were renumbered on 2020-11-24 (ISO 3166-2:IR changelog,
 * https://en.wikipedia.org/wiki/ISO_3166-2:IR; Wikidata's P300 on each
 * province agrees). `country-region-data` 4.1.0 carries the old numbering, in
 * which IR-07 is Tehran; today IR-07 is Fars and Tehran is IR-23. Mapped by
 * province, and checked: every upstream part appears once, and the result is
 * exactly IR-00 to IR-30.
 *
 * The migration `20270115090000_iran_iso_3166_2_codes` moves an existing
 * instance's rows, zones and rules by the same table.
 */
const ISO_CORRECTIONS = {
  IR: {
    "01": "03", // East Azerbaijan
    "02": "04", // West Azerbaijan
    "03": "24", // Ardabil
    "04": "10", // Isfahan
    "05": "16", // Ilam
    "06": "18", // Bushehr
    "07": "23", // Tehran
    "08": "14", // Chaharmahal and Bakhtiari
    10: "06", // Khuzestan
    11: "19", // Zanjan
    12: "20", // Semnan
    13: "11", // Sistan and Baluchestan
    14: "07", // Fars
    15: "08", // Kerman
    16: "12", // Kurdistan
    17: "05", // Kermanshah
    18: "17", // Kohgiluyeh and Boyer-Ahmad
    19: "01", // Gilan
    20: "15", // Lorestan
    21: "02", // Mazandaran
    22: "00", // Markazi
    23: "22", // Hormozgan
    24: "13", // Hamadan
    25: "21", // Yazd
    26: "25", // Qom
    27: "27", // Golestan
    28: "26", // Qazvin
    29: "29", // South Khorasan
    30: "09", // Razavi Khorasan
    32: "30", // Alborz
    61: "28", // North Khorasan
  },
};

for (const [country, table] of Object.entries(ISO_CORRECTIONS)) {
  const upstream = (regionData.allCountries.find((row) => row[1] === country)?.[2] ?? []).map(
    ([, part]) => part,
  );
  const missing = upstream.filter((part) => !(part in table));
  const corrected = new Set(Object.values(table));
  if (missing.length > 0 || corrected.size !== Object.keys(table).length) {
    throw new Error(
      `[geo] ${country}: the correction table does not cover the upstream codes exactly (${missing.join(", ")})`,
    );
  }
}

const currentPart = (country, part) => ISO_CORRECTIONS[country]?.[part] ?? part;

// `allCountries` is the tuple list: `[name, alpha2, [[regionName, isoPart], …]]`.
// Named explicitly rather than by a `default ?? module` dance — a fallback that
// silently yields an empty array is how this script produced a seed with zero
// subdivisions and reported success.
const subdivisionsByCountry = new Map(regionData.allCountries.map((row) => [row[1], row[2]]));

const out = {
  provenance: {
    generatedBy: "scripts/geo/build-geo-seed.mjs",
    // Stamped by hand rather than by `new Date()`, so re-running the script on
    // unchanged inputs produces an unchanged file and a diff means the DATA
    // moved. The date is the day the extract was taken.
    retrieved: "2026-09-06",
    sources: [
      {
        name: clPkg.name,
        version: clPkg.version,
        license: clPkg.license,
        licenseFile: "node_modules/countries-list/LICENSE",
        url: "https://github.com/annexare/Countries",
        provides: "continents; ISO 3166-1 alpha-2 countries with their continent",
      },
      {
        name: crPkg.name,
        version: crPkg.version,
        license: crPkg.license,
        licenseFile: "node_modules/country-region-data/LICENSE.txt",
        url: "https://github.com/country-regions/country-region-data",
        provides: "first-level subdivisions with their ISO 3166-2 sub-parts",
      },
    ],
    subdivisionFootprint: SUBDIVISION_FOOTPRINT,
    isoCorrections: Object.fromEntries(
      Object.entries(ISO_CORRECTIONS).map(([country, table]) => [
        country,
        "renumbered 2020-11-24 (ISO 3166-2 changelog); upstream codes mapped to today's",
      ]),
    ),
  },
  continents: Object.entries(continents)
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.code.localeCompare(b.code)),
  countries: Object.entries(countries)
    .map(([code, c]) => ({
      code,
      name: c.name,
      continent: c.continent,
      subdivisions: SUBDIVISION_FOOTPRINT.includes(code)
        ? (subdivisionsByCountry.get(code) ?? [])
            .map(([name, part]) => ({ name, isoCode: `${code}-${currentPart(code, part)}` }))
            .sort((a, b) => a.isoCode.localeCompare(b.isoCode))
        : [],
    }))
    .sort((a, b) => a.code.localeCompare(b.code)),
};

writeFileSync("src/services/reference/data/geo.json", `${JSON.stringify(out, null, 2)}\n`);
const subdivisions = out.countries.reduce((sum, c) => sum + c.subdivisions.length, 0);
console.log(
  `[geo] ${out.continents.length} continents, ${out.countries.length} countries, ` +
    `${subdivisions} subdivisions across ${SUBDIVISION_FOOTPRINT.length} countries`,
);
