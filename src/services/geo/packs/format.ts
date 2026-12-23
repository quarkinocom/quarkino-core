/**
 * A division pack: places an instance may add to its tree, kept as one JSON
 * file per pack under `data/` and installed on demand (the division packs
 * proposal, §5.1). The kernel's tree stops at provinces; a pack carries what is
 * below them for one country, with where it came from and under what licence.
 *
 * This module only reads and checks a pack. Writing it is `apply.ts`.
 */

/** The levels a pack may carry: everything below a country. */
export const PACK_LEVELS = ["PROVINCE", "CITY", "TOWN", "NEIGHBOURHOOD"] as const;
export type PackLevel = (typeof PACK_LEVELS)[number];

/** How deep each level sits; a child is always strictly deeper than its parent. */
const RANK: Record<"COUNTRY" | PackLevel, number> = {
  COUNTRY: 0,
  PROVINCE: 1,
  CITY: 2,
  TOWN: 2,
  NEIGHBOURHOOD: 3,
};

/*
 * The row rules, one function each, so a pack's file and an operator's
 * spreadsheet of places (`services/import/definitions/divisions.import.ts`)
 * are held to the same ones rather than to two copies that drift.
 */

/** Whether a place of `level` may sit under one of `parent`'s: strictly deeper, by the pack's ranks. */
export function sitsBelow(level: PackLevel, parent: "COUNTRY" | PackLevel): boolean {
  return RANK[level] > RANK[parent];
}

/** The longest name a place may have, in any locale. */
export const MAX_PLACE_NAME = 200;

/** Whether `name` is a name a place may carry: not blank, and not overlong. */
export function isPlaceName(name: unknown): name is string {
  return typeof name === "string" && name.trim() !== "" && name.length <= MAX_PLACE_NAME;
}

/** The locales a place in `country` must be named in, beyond the base (English) name. */
export function requiredNameLocales(country: string): readonly string[] {
  return REQUIRED_NAMES[country] ?? [];
}

/** Whether `iso` is an ISO code a place of `level` in `country` may carry: a province's, under the country. */
export function isoFits(iso: string, level: PackLevel, country: string): boolean {
  return level === "PROVINCE" && iso.startsWith(`${country}-`) && iso.length > country.length + 1;
}

/** The bound of each coordinate, in degrees. */
export const COORDINATE_LIMIT = { lat: 90, lng: 180 } as const;

/** Whether a latitude (`lat`) or longitude (`lng`) is a number within its range. */
export function coordinateFits(axis: keyof typeof COORDINATE_LIMIT, value: unknown): boolean {
  return (
    typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= COORDINATE_LIMIT[axis]
  );
}

/**
 * The licences a pack may ship under, and whether each needs an attribution
 * line. AGENTS.md rule 10 and the proposal's §4.10: data whose licence is not
 * known, or one that forbids redistribution, never ships in the image.
 */
export const PACK_LICENCES: Readonly<Record<string, { attribution: boolean }>> = {
  "CC0-1.0": { attribution: false },
  "CC-BY-4.0": { attribution: true },
};

/** The locales a country's places must be named in, beyond the base (English) name. */
const REQUIRED_NAMES: Readonly<Record<string, readonly string[]>> = {
  // The maintainer's decision for the Iran packs: every Iranian place has a Persian name.
  IR: ["fa"],
};

export interface PackRow {
  /** Stable across versions: `wd:Q3616` (Wikidata), `gn:112931` (GeoNames). */
  key: string;
  level: PackLevel;
  /** `country:IR`, or the key of a row before it here or in a pack it requires. */
  parent: string;
  /** ISO 3166-2, on a province only. A province with one binds to the kernel's row. */
  iso?: string;
  /** By locale. `en` is the base name; the others become translations. */
  names: Record<string, string>;
  lat?: number;
  lng?: number;
}

export interface PackSource {
  name: string;
  license: string;
  url: string;
  retrieved: string;
  queries?: string[];
  files?: string[];
}

export interface DivisionPack {
  formatVersion: 1;
  key: string;
  version: string;
  title: Record<string, string>;
  description: Record<string, string>;
  country: string;
  levels: PackLevel[];
  requires: string[];
  license: string;
  attribution: string | null;
  generatedBy: string;
  sources: PackSource[];
  rows: PackRow[];
}

const PACK_KEY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ROW_KEY = /^(?:wd:Q[1-9][0-9]*|gn:[1-9][0-9]*)$/;
const VERSION = /^[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}$/;

export class PackFormatError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function namesOf(value: unknown, what: string): Record<string, string> {
  if (!isRecord(value)) throw new PackFormatError(`${what} has no names.`);
  for (const [locale, name] of Object.entries(value)) {
    if (typeof name !== "string" || !name.trim() || name.length > 200) {
      throw new PackFormatError(`${what} has an empty or overlong ${locale} name.`);
    }
  }
  return value as Record<string, string>;
}

/**
 * Check one pack's file on its own: its header, and every row against the rows
 * before it. A parent in another pack is resolved by `checkPacks`, which knows
 * them all. Refuses with a message naming the pack and the row.
 */
export function checkPack(
  input: unknown,
  known: ReadonlyMap<string, PackRow> = new Map(),
): DivisionPack {
  if (!isRecord(input)) throw new PackFormatError("A division pack is a JSON object.");
  const key = input.key;
  if (typeof key !== "string" || !PACK_KEY.test(key)) {
    throw new PackFormatError(`A division pack's key is lower-case words joined by hyphens.`);
  }
  const what = `Division pack "${key}"`;
  if (input.formatVersion !== 1) throw new PackFormatError(`${what}: formatVersion must be 1.`);
  if (typeof input.version !== "string" || !VERSION.test(input.version)) {
    throw new PackFormatError(`${what}: version is a date, YYYY.M.D.`);
  }
  const title = namesOf(input.title, `${what}'s title`);
  if (!title.en) throw new PackFormatError(`${what} has no English title.`);
  const description = namesOf(input.description, `${what}'s description`);
  const country = input.country;
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) {
    throw new PackFormatError(`${what}: country is an ISO 3166-1 alpha-2 code.`);
  }
  const levels = input.levels;
  if (
    !Array.isArray(levels) ||
    levels.length === 0 ||
    levels.some((level) => !(PACK_LEVELS as readonly unknown[]).includes(level))
  ) {
    throw new PackFormatError(`${what}: levels are some of ${PACK_LEVELS.join(", ")}.`);
  }
  const requires = input.requires;
  if (!Array.isArray(requires) || requires.some((r) => typeof r !== "string" || r === key)) {
    throw new PackFormatError(`${what}: requires lists other packs' keys.`);
  }
  const license = input.license;
  const terms = typeof license === "string" ? PACK_LICENCES[license] : undefined;
  if (!terms) {
    throw new PackFormatError(
      `${what}: licence ${String(license)} is not one a pack may ship under (${Object.keys(PACK_LICENCES).join(", ")}).`,
    );
  }
  const attribution = input.attribution ?? null;
  if (terms.attribution && (typeof attribution !== "string" || !attribution.trim())) {
    throw new PackFormatError(`${what}: ${String(license)} needs an attribution line.`);
  }
  const sources = input.sources;
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new PackFormatError(`${what} names no source.`);
  }
  for (const source of sources) {
    if (
      !isRecord(source) ||
      typeof source.name !== "string" ||
      typeof source.url !== "string" ||
      typeof source.retrieved !== "string" ||
      typeof source.license !== "string" ||
      !PACK_LICENCES[source.license]
    ) {
      throw new PackFormatError(
        `${what}: every source has a name, a url, the date it was retrieved, and a licence a pack may ship under.`,
      );
    }
  }
  if (typeof input.generatedBy !== "string" || !input.generatedBy.trim()) {
    throw new PackFormatError(`${what} does not say which script generated it.`);
  }

  const rows = input.rows;
  if (!Array.isArray(rows) || rows.length === 0) throw new PackFormatError(`${what} has no rows.`);
  const required = requiredNameLocales(country);
  const seen = new Map<string, PackRow>();
  const isos = new Set<string>();
  for (const [index, raw] of rows.entries()) {
    if (!isRecord(raw)) throw new PackFormatError(`${what}, row ${index + 1}, is not an object.`);
    const rowKey = raw.key;
    if (typeof rowKey !== "string" || !ROW_KEY.test(rowKey)) {
      throw new PackFormatError(
        `${what}, row ${index + 1}: key ${String(rowKey)} is not wd:Q<n> or gn:<n>.`,
      );
    }
    const at = `${what}, row ${rowKey}`;
    if (seen.has(rowKey) || known.has(rowKey)) throw new PackFormatError(`${at} is listed twice.`);
    const level = raw.level as PackLevel;
    if (!levels.includes(level)) {
      throw new PackFormatError(`${at}: level ${String(level)} is not one of the pack's levels.`);
    }
    const parent = raw.parent;
    let parentLevel: "COUNTRY" | PackLevel;
    if (parent === `country:${country}`) {
      parentLevel = "COUNTRY";
    } else {
      const above =
        typeof parent === "string" ? (seen.get(parent) ?? known.get(parent)) : undefined;
      if (!above) {
        throw new PackFormatError(
          `${at}: its parent ${String(parent)} is neither country:${country} nor a row listed before it.`,
        );
      }
      parentLevel = above.level;
    }
    if (!sitsBelow(level, parentLevel)) {
      throw new PackFormatError(
        `${at}: a ${level} cannot sit under a place at its own depth or deeper.`,
      );
    }
    const names = namesOf(raw.names, at);
    if (!names.en) throw new PackFormatError(`${at} has no English name.`);
    for (const locale of required) {
      if (!names[locale]) throw new PackFormatError(`${at} has no ${locale} name.`);
    }
    if (raw.iso !== undefined) {
      if (typeof raw.iso !== "string" || !isoFits(raw.iso, level, country)) {
        throw new PackFormatError(`${at}: an ISO code is a province's, under ${country}.`);
      }
      if (isos.has(raw.iso)) throw new PackFormatError(`${at}: ${raw.iso} is listed twice.`);
      isos.add(raw.iso);
    }
    for (const axis of ["lat", "lng"] as const) {
      const value = raw[axis];
      if (value !== undefined && !coordinateFits(axis, value)) {
        throw new PackFormatError(`${at}: ${axis} is out of range.`);
      }
    }
    seen.set(rowKey, raw as unknown as PackRow);
  }
  return {
    formatVersion: 1,
    key,
    version: input.version,
    title,
    description,
    country,
    levels: levels as PackLevel[],
    requires: requires as string[],
    license: license as string,
    attribution: attribution as string | null,
    generatedBy: input.generatedBy,
    sources: sources as PackSource[],
    rows: rows as PackRow[],
  };
}

/**
 * Check every pack together: each alone, each `requires` naming a pack that is
 * there and of the same country, no cycle, and a parent in a required pack
 * resolved against that pack's rows. In dependency order.
 */
export function checkPacks(inputs: readonly unknown[]): DivisionPack[] {
  const raw = new Map<string, unknown>();
  for (const input of inputs) {
    const key = isRecord(input) ? input.key : undefined;
    if (typeof key !== "string") throw new PackFormatError("A division pack has no key.");
    if (raw.has(key)) throw new PackFormatError(`Division pack "${key}" is there twice.`);
    raw.set(key, input);
  }
  const checked = new Map<string, DivisionPack>();
  const visiting = new Set<string>();
  const visit = (key: string): DivisionPack => {
    const done = checked.get(key);
    if (done) return done;
    if (visiting.has(key)) throw new PackFormatError(`Division pack "${key}" requires itself.`);
    const input = raw.get(key);
    if (input === undefined) throw new PackFormatError(`No division pack is called "${key}".`);
    visiting.add(key);
    const requires = isRecord(input) && Array.isArray(input.requires) ? input.requires : [];
    const known = new Map<string, PackRow>();
    for (const dependency of requires as string[]) {
      if (!raw.has(dependency)) {
        throw new PackFormatError(
          `Division pack "${key}" requires "${dependency}", which is not there.`,
        );
      }
      const above = visit(dependency);
      if (isRecord(input) && above.country !== input.country) {
        throw new PackFormatError(
          `Division pack "${key}" requires "${dependency}" of another country.`,
        );
      }
      for (const row of rowsWithRequired(above, checked)) known.set(row.key, row);
    }
    const pack = checkPack(input, known);
    visiting.delete(key);
    checked.set(key, pack);
    return pack;
  };
  for (const key of raw.keys()) visit(key);
  return [...checked.values()];
}

/** A pack's rows and those of every pack it requires, the required first. */
export function rowsWithRequired(
  pack: DivisionPack,
  packs: ReadonlyMap<string, DivisionPack>,
): PackRow[] {
  const rows: PackRow[] = [];
  for (const dependency of pack.requires) {
    const above = packs.get(dependency);
    if (above) rows.push(...rowsWithRequired(above, packs));
  }
  rows.push(...pack.rows);
  return rows;
}
