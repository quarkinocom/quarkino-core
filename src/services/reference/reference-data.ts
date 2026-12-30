import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceRow,
  type ReferenceStore,
  type ReferenceTx,
} from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import { childPathDepth } from "../tree/materialized-path.js";
import { bustEntityTranslations } from "../../lib/cache/translation-cache.js";
import { CONTINENT_NAMES, EU_CODES, GEO } from "./geo-source.js";

/**
 * Places, as the kernel's reference data (M71 T71.3). The data is the vendored
 * extract in `data/geo.json` (M54 T54.9), read by `geo-source.ts`.
 *
 * **Countries converge.** A country's name, EU membership and continent are
 * the ISO data, not a preference: the seed always rewrote them, and so does
 * this. EU membership comes from the written-out member list, never from the
 * dataset's continent: Europe is not the European Union.
 *
 * **The division tree is a starting point** (D54.6): continents, countries,
 * and the province tier of the countries in the extract's footprint. An
 * operator renames a province or adds a city below it, and a sync never undoes
 * either. A division's key is its code, so one an operator renamed or moved is
 * still recognised, and one they deleted stays deleted.
 */

const SINCE = "1.0.0";

const continentName = new Map(GEO.continents.map((continent) => [continent.code, continent.name]));

export const countries = defineReferenceData({
  key: "reference.countries",
  owner: "kernel",
  description: "ISO 3166-1 countries, with their continent and EU membership.",
  since: SINCE,
  converge: ["name", "isEu", "region"],
  default: [],
  rows: () =>
    GEO.countries.map((country) => ({
      key: country.code,
      fields: {
        name: country.name,
        isEu: EU_CODES.has(country.code),
        // The continent's NAME, which is what this column has always meant.
        region: continentName.get(country.continent) ?? null,
      },
    })),
  store: tableStore({
    table: (tx) => tx.country,
    keyColumn: "code",
    fields: ["name", "isEu", "region"],
  }),
});

type Level = "CONTINENT" | "COUNTRY" | "PROVINCE";

interface Placed {
  id: string;
  path: string;
  depth: number;
}

/** `CONTINENT:EU`, `COUNTRY:IT`, `PROVINCE:IT-25`: a division by its code. */
const divisionKey = (level: Level, code: string) => `${level}:${code}`;
const continentCode = new Map(GEO.continents.map((continent) => [continent.name, continent.code]));

/** The seeded tiers as they stand, by key: what `read` answers and `createMany` hangs children on. */
async function placedDivisions(tx: ReferenceTx) {
  const rows = await tx.division.findMany({
    where: { level: { in: ["CONTINENT", "COUNTRY", "PROVINCE"] } },
    select: {
      id: true,
      level: true,
      name: true,
      path: true,
      depth: true,
      countryCode: true,
      isoCode: true,
      parentId: true,
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byKey = new Map<string, (typeof rows)[number] & { parentKey: string | null }>();
  const keyOf = (row: (typeof rows)[number]): string | undefined => {
    if (row.level === "CONTINENT") {
      const code = continentCode.get(row.name);
      return code ? divisionKey("CONTINENT", code) : undefined;
    }
    if (row.level === "COUNTRY" && row.countryCode) {
      return divisionKey("COUNTRY", row.countryCode);
    }
    if (row.level === "PROVINCE" && row.isoCode) return divisionKey("PROVINCE", row.isoCode);
    return undefined;
  };
  for (const row of rows) {
    const key = keyOf(row);
    if (!key || byKey.has(key)) continue;
    const parent = row.parentId ? byId.get(row.parentId) : undefined;
    byKey.set(key, { ...row, parentKey: parent ? (keyOf(parent) ?? null) : null });
  }
  return byKey;
}

const BATCH = 1000;

const divisionStore: ReferenceStore = {
  async read(tx, keys) {
    const wanted = new Set(keys);
    const placed = await placedDivisions(tx);
    return new Map<string, ReferenceFields>(
      [...placed]
        .filter(([key]) => wanted.has(key))
        .map(([key, row]) => [
          key,
          {
            level: row.level,
            parentKey: row.parentKey,
            countryCode: row.countryCode,
            isoCode: row.isoCode,
            name: row.name,
          },
        ]),
    );
  },
  async create(tx, row) {
    await divisionStore.createMany!(tx, [row]);
  },
  async createMany(tx, rows) {
    const placed = new Map<string, Placed>(
      [...(await placedDivisions(tx))].map(([key, row]) => [key, row]),
    );
    // Parents before children: a tier at a time, in batches, as the seed did.
    for (const level of ["CONTINENT", "COUNTRY", "PROVINCE"] as const) {
      const tier = rows.filter((row) => row.fields.level === level);
      for (let start = 0; start < tier.length; start += BATCH) {
        const batch = tier.slice(start, start + BATCH);
        const created = await tx.division.createManyAndReturn({
          data: batch.map((row) => {
            const parentKey = row.fields.parentKey as string | null;
            const parent = parentKey ? placed.get(parentKey) : undefined;
            if (parentKey && !parent) {
              throw new Error(
                `Division ${row.key} names a parent that does not exist: ${parentKey}`,
              );
            }
            return {
              parentId: parent?.id ?? null,
              level,
              name: row.fields.name as string,
              ...childPathDepth(parent ?? null),
              countryCode: (row.fields.countryCode as string | null) ?? null,
              isoCode: (row.fields.isoCode as string | null) ?? null,
            };
          }),
          select: { id: true, path: true, depth: true },
        });
        created.forEach((division, index) => placed.set(batch[index]!.key, division));
      }
    }
  },
  async update(tx, key, fields) {
    // A newer dataset may rename an untouched division. Moving one is a
    // subtree's paths, and an operator's act: refused loudly rather than done
    // half-way.
    if ("parentKey" in fields) {
      throw new Error(
        `Division ${key} would move under ${String(fields.parentKey)}; move it in the panel.`,
      );
    }
    const division = (await placedDivisions(tx)).get(key);
    if (!division) throw new Error(`Division ${key} is not there to update.`);
    await tx.division.update({
      where: { id: division.id },
      data: { ...(typeof fields.name === "string" ? { name: fields.name } : {}) },
    });
  },
};

function divisionRows(): ReferenceRow[] {
  const division = (
    level: Level,
    code: string,
    name: string,
    parentKey: string | null,
    codes: { countryCode?: string; isoCode?: string } = {},
  ): ReferenceRow => ({
    key: divisionKey(level, code),
    fields: {
      level,
      parentKey,
      countryCode: codes.countryCode ?? null,
      isoCode: codes.isoCode ?? null,
      name,
    },
  });
  // Only the countries whose continent the extract knows, as the seed did.
  const placed = GEO.countries.filter((country) => continentName.has(country.continent));
  return [
    ...GEO.continents.map((continent) =>
      division("CONTINENT", continent.code, continent.name, null),
    ),
    ...placed.map((country) =>
      division("COUNTRY", country.code, country.name, divisionKey("CONTINENT", country.continent), {
        countryCode: country.code,
      }),
    ),
    ...placed.flatMap((country) =>
      country.subdivisions.map((subdivision) =>
        division(
          "PROVINCE",
          subdivision.isoCode,
          subdivision.name,
          divisionKey("COUNTRY", country.code),
          { isoCode: subdivision.isoCode },
        ),
      ),
    ),
  ];
}

export const divisions = defineReferenceData({
  key: "reference.divisions",
  owner: "kernel",
  description:
    "The division tree's first tiers: continents, countries, and the provinces of the countries in the extract's footprint.",
  dependsOn: ["reference.countries"],
  since: SINCE,
  // The level and the codes are what the key is. The parent and the name are
  // the operator's: a province moved or renamed in the panel stays so.
  converge: ["level", "countryCode", "isoCode"],
  default: ["parentKey", "name"],
  rows: divisionRows,
  store: divisionStore,
});

/** The continents as they stand, by code; one an operator renamed or deleted is not among them. */
async function continentIds(tx: ReferenceTx): Promise<Map<string, string>> {
  const rows = await tx.division.findMany({
    where: { level: "CONTINENT", name: { in: [...continentCode.keys()] } },
    select: { id: true, name: true },
    orderBy: { id: "desc" },
  });
  return new Map(rows.map((row) => [continentCode.get(row.name)!, row.id]));
}

const continentNameAt = (entityId: string, locale: string) => ({
  entityType: "division",
  entityId,
  field: "name",
  locale,
});

/** `EU:fa`: one continent's name in one language, a row of the translation store. */
const continentNameStore: ReferenceStore = {
  async read(tx, keys) {
    const wanted = new Set(keys);
    const codeById = new Map([...(await continentIds(tx))].map(([code, id]) => [id, code]));
    const rows = await tx.translation.findMany({
      where: { entityType: "division", field: "name", entityId: { in: [...codeById.keys()] } },
    });
    return new Map<string, ReferenceFields>(
      rows
        .map(
          (row) => [`${codeById.get(row.entityId)}:${row.locale}`, { value: row.value }] as const,
        )
        .filter(([key]) => wanted.has(key)),
    );
  },
  async create(tx, row) {
    const [code, locale] = row.key.split(":") as [string, string];
    const id = (await continentIds(tx)).get(code)!;
    await tx.translation.create({
      data: { ...continentNameAt(id, locale), value: row.fields.value as string },
    });
  },
  async update(tx, key, fields) {
    const [code, locale] = key.split(":") as [string, string];
    const id = (await continentIds(tx)).get(code)!;
    await tx.translation.update({
      where: { entityType_entityId_field_locale: continentNameAt(id, locale) },
      data: { value: fields.value as string },
    });
  },
  async afterCommit(client) {
    const ids = (await continentIds(client)).values();
    for (const id of ids) await bustEntityTranslations("division", id);
  },
};

/**
 * The continents' names, in the store an operator's translations of a place are
 * in, so the panel lists, finds and edits them as it does any other. Both
 * languages: with Persian alone, an English reader of a Persian instance would
 * fall back to the default language's word.
 */
export const continentNames = defineReferenceData({
  key: "reference.continent-names",
  owner: "kernel",
  description: "The Persian and the English name of every continent.",
  dependsOn: ["reference.divisions"],
  since: SINCE,
  converge: [],
  default: ["value"],
  rows: async (_context, tx) =>
    [...(await continentIds(tx)).keys()].flatMap((code) =>
      Object.entries(CONTINENT_NAMES[code] ?? {}).map(([locale, value]) => ({
        key: `${code}:${locale}`,
        fields: { value },
      })),
    ),
  store: continentNameStore,
});
