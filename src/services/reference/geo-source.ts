import extract from "./data/geo.json" with { type: "json" };

/**
 * The vendored geography extract, and the provenance that makes it refreshable
 * (M54 T54.9).
 *
 * ## Where this data came from, and under what licence
 *
 * Read `src/services/reference/data/geo.json`'s own `provenance` block — it records the
 * source packages, their **versions**, their **licences** and the **date the
 * extract was taken**, written there by `scripts/geo/build-geo-seed.mjs` from
 * the packages actually installed rather than from anybody's memory. Refreshing
 * the data a year from now is `npm i -D` the two generators and re-running that
 * script: a task, not an investigation.
 *
 * Both sources are **MIT**, verified from their own LICENSE files:
 *
 *  - `countries-list` — continents, and ISO 3166-1 alpha-2 countries with their
 *    continent.
 *  - `country-region-data` — first-level subdivisions with their ISO 3166-2
 *    sub-parts.
 *
 * ## Why the data is vendored and both generators are devDependencies (#711)
 *
 * The previous source, `country-state-city`, is **GPL-3.0** and sat in
 * `dependencies` — the only copyleft runtime dependency in the tree — while the
 * programme's direction is that an instance is handed to a client, which is
 * distribution. The owner's answer was option 3: source the data from an
 * explicitly permissive dataset and drop the dependency.
 *
 * Vendoring is what makes "drop" true rather than "move". The install imports
 * this JSON and nothing else, so a production image installs neither generator, and
 * the extract is reviewable in a diff instead of being whatever a transitive
 * release happened to contain that week.
 */

// A JSON module import (M71 T71.3), which `tsc` copies into `dist/` beside the
// code: the reference-data sync reads this in production. Moved here from the
// legacy seed's folder for that reason.

export interface GeoSubdivision {
  name: string;
  /** ISO 3166-2, e.g. `IT-25`. */
  isoCode: string;
}

export interface GeoCountry {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
  /** The continent's code in {@link GeoExtract.continents}. */
  continent: string;
  /** Empty for a country outside the subdivision footprint (D54.6). */
  subdivisions: GeoSubdivision[];
}

export interface GeoExtract {
  provenance: {
    generatedBy: string;
    retrieved: string;
    sources: {
      name: string;
      version: string;
      license: string;
      licenseFile: string;
      url: string;
      provides: string;
    }[];
    subdivisionFootprint: string[];
  };
  continents: { code: string; name: string }[];
  countries: GeoCountry[];
}

export const GEO: GeoExtract = extract;

/**
 * What a continent is called, by its code in the extract. Written here: the
 * extract is generated, and its source has the English names alone.
 */
export const CONTINENT_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  AF: { en: "Africa", fa: "آفریقا" },
  AN: { en: "Antarctica", fa: "جنوبگان" },
  AS: { en: "Asia", fa: "آسیا" },
  EU: { en: "Europe", fa: "اروپا" },
  NA: { en: "North America", fa: "آمریکای شمالی" },
  OC: { en: "Oceania", fa: "اقیانوسیه" },
  SA: { en: "South America", fa: "آمریکای جنوبی" },
};

/**
 * The 27 EU member states (ISO 3166-1 alpha-2).
 *
 * 🔴 **Written out, never derived.** `isEu` drives VAT treatment and the
 * EU-free-shipping rule, both binding client rules, and the temptation on
 * meeting a dataset with a `continent` field is to compute this from it. Europe
 * is not the European Union — Switzerland, Norway and the United Kingdom are in
 * the first and not the second — and the version of this list that is inferred
 * from a continent gives free shipping to three countries nobody agreed to and
 * charges the wrong VAT on every order to them.
 *
 * Membership changes by treaty, roughly once a decade, and changing it here is
 * one line somebody deliberately writes.
 */
export const EU_CODES: ReadonlySet<string> = new Set([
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
]);
