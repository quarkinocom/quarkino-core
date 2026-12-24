import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { FALLBACK_LOCALE, localeMeta } from "../../../i18n/locales.js";
import { getEnabledLocales } from "../../i18n/locale-settings.js";
import { defineExporter } from "../define.js";
import type { ExportColumn, ExportRow } from "../types.js";

/**
 * An operator's own places, as a spreadsheet: the export the divisions import
 * pairs with, and so the column contract that import reads back.
 *
 * ## Only the places a spreadsheet put there
 *
 * A row is a place whose `sourceKey` is `custom:<key>`, which is the importer's
 * mark (the schema's comment on `Division.sourceKey`). The kernel's continents,
 * countries and provinces, a pack's places and the ones an operator typed into
 * the panel have no key a file could name them by, so a file that carried them
 * could not be read back without inventing one. A kernel province the import
 * bound by its ISO code carries the mark, and is exported with its other rows.
 *
 * ## Parents before children
 *
 * The rows are in order of depth, then id, so a file read back creates a parent
 * before the places under it: the import resolves a parent against what the
 * rows before it wrote. The cursor is the pair, `<depth>|<id>`.
 *
 * ## One column per language
 *
 * `name` is the base name, which is English, as the kernel's and the packs'
 * places are named. Every other language the instance has enabled is a column
 * of its own, `name_<locale>`, read from the translation store. They are
 * dynamic because the languages are data: a third language is a third column
 * the day it is enabled, with no release.
 */

/** The prefix the importer marks its places with, and strips from the key a file carries. */
export const IMPORTED_KEY_PREFIX = "custom:";

/** The column a locale's name is in. */
export const nameColumnKey = (locale: string) => `name_${locale}`;

export const DIVISION_COLUMNS: ExportColumn[] = [
  {
    key: "key",
    label: "Key",
    labelKey: "kernel_transfer.field.key",
    type: "text",
    source: { model: "Division", column: "sourceKey" },
  },
  {
    key: "parent",
    label: "Parent",
    labelKey: "kernel_transfer.field.parent",
    type: "text",
    source: { model: "Division", column: "parentId" },
  },
  {
    key: "level",
    label: "Level",
    labelKey: "kernel_transfer.field.level",
    type: "text",
    source: { model: "Division", column: "level" },
  },
  {
    key: "name",
    label: "Name",
    labelKey: "kernel_transfer.field.name",
    type: "text",
    source: { model: "Division", column: "name" },
  },
  {
    key: "iso",
    label: "ISO code",
    labelKey: "kernel_transfer.field.iso_code",
    type: "text",
    source: { model: "Division", column: "isoCode" },
  },
  {
    key: "latitude",
    label: "Latitude",
    labelKey: "kernel_transfer.field.latitude",
    type: "number",
    source: { model: "Division", column: "latitude" },
  },
  {
    key: "longitude",
    label: "Longitude",
    labelKey: "kernel_transfer.field.longitude",
    type: "number",
    source: { model: "Division", column: "longitude" },
  },
];

/** The enabled languages a place is named in beyond its base name, in the instance's order. */
export async function extraNameLocales(): Promise<string[]> {
  return (await getEnabledLocales()).filter((locale) => locale !== FALLBACK_LOCALE);
}

async function nameColumns(): Promise<ExportColumn[]> {
  return (await extraNameLocales()).map((locale) => ({
    key: nameColumnKey(locale),
    label: `Name (${localeMeta(locale)?.name ?? locale})`,
    type: "text",
    source: { model: "Translation", column: "value" },
  }));
}

const PARENT_SELECT = {
  id: true,
  level: true,
  countryCode: true,
  isoCode: true,
  sourceKey: true,
} as const;

/**
 * How a file names a place as a parent: a country by its code, a place this
 * import wrote by its key, a pack's place by its key, a province by its ISO
 * code. A place with none of them (one typed into the panel) has no name a
 * file can use, and is written blank: the import refuses the row and says so.
 */
export function parentReference(parent: {
  level: string;
  countryCode: string | null;
  isoCode: string | null;
  sourceKey: string | null;
}): string {
  if (parent.level === "COUNTRY" && parent.countryCode) return parent.countryCode;
  if (parent.sourceKey?.startsWith(IMPORTED_KEY_PREFIX)) {
    return parent.sourceKey.slice(IMPORTED_KEY_PREFIX.length);
  }
  if (parent.sourceKey) return parent.sourceKey;
  if (parent.level === "PROVINCE" && parent.isoCode) return parent.isoCode;
  return "";
}

const IMPORTED: Prisma.DivisionWhereInput = { sourceKey: { startsWith: IMPORTED_KEY_PREFIX } };

function afterCursor(after: string | null): Prisma.DivisionWhereInput {
  if (after === null) return IMPORTED;
  const [depthText, id] = after.split("|");
  const depth = Number(depthText);
  return {
    ...IMPORTED,
    OR: [{ depth: { gt: depth } }, { depth, id: { gt: id ?? "" } }],
  };
}

export const divisionsExport = defineExporter({
  key: "geo.divisions",
  label: "Places",
  labelKey: "kernel_transfer.export.geo_divisions.label",
  description:
    "The places an operator loaded from a spreadsheet, one row each, parents first: the key, " +
    "the parent, the level, the name in English and in every other enabled language, the ISO " +
    "code of a province, and the coordinates. Edit the file and import it back: the key is " +
    "what names a place.",
  descriptionKey: "kernel_transfer.export.geo_divisions.description",
  // Its own verb: a list of the instance's places is not a secret, but taking
  // the whole tree out is a different act from reading one place in the panel.
  permission: "divisions.export",
  fileStem: "places",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  scope: {
    model: "Division",
    listPermission: "divisions.list",
    ownerNote:
      "a place is reference data on `Country`'s footing — every organisation sees the same " +
      "tree, and `Division` carries no owner or organisation column.",
  },
  columns: DIVISION_COLUMNS,
  dynamicColumns: () => nameColumns(),
  cursorField: "depth|id",

  count: () => prisma.division.count({ where: IMPORTED }),

  page: async (context, after) => {
    const rows = await prisma.division.findMany({
      where: afterCursor(after),
      orderBy: [{ depth: "asc" }, { id: "asc" }],
      take: context.batchSize,
    });
    const parentIds = [...new Set(rows.flatMap((row) => (row.parentId ? [row.parentId] : [])))];
    const ids = rows.map((row) => row.id);
    const [parents, translations] = await Promise.all([
      prisma.division.findMany({ where: { id: { in: parentIds } }, select: PARENT_SELECT }),
      prisma.translation.findMany({
        where: { entityType: "division", field: "name", entityId: { in: ids } },
        select: { entityId: true, locale: true, value: true },
      }),
    ]);
    const parentById = new Map(parents.map((parent) => [parent.id, parent]));
    const names = new Map<string, Map<string, string>>();
    for (const translation of translations) {
      const byLocale = names.get(translation.entityId) ?? new Map<string, string>();
      byLocale.set(translation.locale, translation.value);
      names.set(translation.entityId, byLocale);
    }
    const localeColumns = context.columns.filter((column) => column.key.startsWith("name_"));

    const out: ExportRow[] = rows.map((division) => {
      const parent = division.parentId ? parentById.get(division.parentId) : undefined;
      const row: ExportRow = {
        key: division.sourceKey!.slice(IMPORTED_KEY_PREFIX.length),
        parent: parent ? parentReference(parent) : "",
        level: division.level,
        name: division.name,
        iso: division.isoCode ?? "",
        latitude: division.latitude === null ? null : Number(division.latitude.toString()),
        longitude: division.longitude === null ? null : Number(division.longitude.toString()),
      };
      for (const column of localeColumns) {
        const locale = column.key.slice("name_".length);
        row[column.key] = names.get(division.id)?.get(locale) ?? "";
      }
      return row;
    });

    const last = rows.at(-1);
    return {
      rows: out,
      nextCursor: rows.length < context.batchSize || !last ? null : `${last.depth}|${last.id}`,
    };
  },
});
