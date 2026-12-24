import type { Prisma, PrismaClient } from "../../../generated/prisma/client.js";
import {
  defineReferenceData,
  type ReferenceDataDefinition,
  type ReferenceFields,
  type ReferenceRow,
  type ReferenceTx,
} from "../../../data/reference/define.js";
import { bustEntityTranslations } from "../../../lib/cache/translation-cache.js";
import { childPathDepth, descendantPrefix } from "../../tree/materialized-path.js";
import { rowsWithRequired, type DivisionPack, type PackLevel, type PackRow } from "./format.js";

/**
 * A division pack, applied through the reference-data engine (the proposal's
 * §5.3): one definition per pack, so the engine's decision table and ledger
 * decide what an install and an update write, and an operator's edit survives
 * an update by construction:
 *
 * - a place the pack adds is created, and recorded in the ledger;
 * - a place nobody touched follows a newer version (a rename, a new Persian name);
 * - a place an operator renamed, translated, moved or deleted is left as it is;
 * - a place a newer version drops is left as it is, and reported by the caller.
 *
 * A province with an ISO code is BOUND to the kernel's row of that code rather
 * than created: the kernel owns its base name, and the pack adds only its
 * translations. It is never marked with the pack's key, so an uninstall leaves
 * it, and `reference.divisions` never reads it as edited.
 *
 * The definition is not in the composed registry: a pack is applied only when
 * an operator, a recipe or an upgrade of an installed pack asks, never by the
 * sync every install and upgrade runs.
 */

export const packDefinitionKey = (pack: Pick<DivisionPack, "key">) => `division-packs.${pack.key}`;

/** A row's `default` fields, which an operator owns once written. */
const FIELDS = ["parentKey", "name", "translations", "latitude", "longitude"] as const;

/** The tiers a pack's rows are created in, parents first: a child is always strictly deeper. */
const TIERS: readonly (readonly PackLevel[])[] = [
  ["PROVINCE"],
  ["CITY", "TOWN"],
  ["NEIGHBOURHOOD"],
];

const BATCH = 1000;

interface Located {
  id: string;
  level: string;
  name: string;
  path: string;
  depth: number;
  parentId: string | null;
  countryCode: string | null;
  isoCode: string | null;
  sourceKey: string | null;
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
}

const SELECT = {
  id: true,
  level: true,
  name: true,
  path: true,
  depth: true,
  parentId: true,
  countryCode: true,
  isoCode: true,
  sourceKey: true,
  latitude: true,
  longitude: true,
} as const;

/** As `Decimal(9, 6)` stores it, so a value read back hashes as the value written. */
const coordinate = (value: number | undefined) =>
  value === undefined ? null : Number(value.toFixed(6));
const fromDecimal = (value: Prisma.Decimal | null) =>
  value === null ? null : Number(value.toString());

/** Every name but the base (English) one, by locale, in a stable order. */
function translationsOf(names: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.keys(names)
      .filter((locale) => locale !== "en")
      .sort()
      .map((locale) => [locale, names[locale]!]),
  );
}

/** A place that stops a pack's install: the pack's row, and the place and key that hold it. */
export interface PackConflict {
  key: string;
  name: string;
  level: string;
  heldBy: string;
}

/** The key a spreadsheet import gives a place, which `adopt` may take over. */
const IMPORTED_PREFIX = "custom:";

/** The import's own record that a pack took one of its places over (its key → the pack's). */
export const ADOPTED_LEDGER = "division-imports.adopted";

/**
 * An install refused because places another source holds stand where the pack
 * would put its own. Every one of them, so the operator fixes them all at once;
 * thrown inside the sync's transaction, so nothing was written.
 */
export class PackConflicts extends Error {
  constructor(
    readonly pack: string,
    readonly conflicts: readonly PackConflict[],
  ) {
    super(
      `Division pack ${pack}: ${conflicts.length} place(s) already held by another source ` +
        `under the same parent. ` +
        conflicts
          .map((c) => `${c.key} would be "${c.name}" (${c.level}), which ${c.heldBy} holds`)
          .join("; ") +
        `. Rename or delete those places, or install with adopt to take over an import's, then install again.`,
    );
  }
}

export interface PackApplyOptions {
  /**
   * Take over a place a spreadsheet import made where the pack would put its
   * own: it gains the pack's key, keeps the operator's names, and gets only
   * what it lacks (a name in another language, coordinates).
   */
  adopt?: boolean;
}

/** The pack's names in languages the place has none in; the ones it has stay. */
async function fillMissingNames(tx: ReferenceTx, id: string, names: Record<string, string>) {
  const data = Object.entries(names).map(([locale, value]) => ({
    entityType: "division",
    entityId: id,
    field: "name",
    locale,
    value,
  }));
  if (data.length === 0) return;
  await tx.translation.createMany({ data, skipDuplicates: true });
  await bustEntityTranslations("division", id);
}

export function packDefinition(
  pack: DivisionPack,
  packs: ReadonlyMap<string, DivisionPack>,
  options: PackApplyOptions = {},
): ReferenceDataDefinition {
  const countryKey = `country:${pack.country}`;
  // The pack's rows and those of the packs it requires: a neighbourhood's
  // parent may be a city of another pack.
  const everyRow = rowsWithRequired(pack, packs);
  const isoOf = new Map(everyRow.filter((row) => row.iso).map((row) => [row.key, row.iso!]));
  const keyOfIso = new Map([...isoOf].map(([key, iso]) => [iso, key]));

  /** The rows that exist for `keys`: the country node, the bound provinces, and the rest by `sourceKey`. */
  async function locate(tx: ReferenceTx, keys: Iterable<string>): Promise<Map<string, Located>> {
    const wanted = [...new Set(keys)];
    const found = new Map<string, Located>();
    if (wanted.includes(countryKey)) {
      const country = await tx.division.findFirst({
        where: { level: "COUNTRY", countryCode: pack.country },
        select: SELECT,
      });
      if (country) found.set(countryKey, country);
    }
    const isos = wanted.flatMap((key) => (isoOf.has(key) ? [isoOf.get(key)!] : []));
    if (isos.length > 0) {
      const bound = await tx.division.findMany({
        where: { level: "PROVINCE", isoCode: { in: isos } },
        select: SELECT,
      });
      for (const row of bound) found.set(keyOfIso.get(row.isoCode!)!, row);
    }
    const sourced = wanted.filter((key) => key !== countryKey && !isoOf.has(key));
    for (let start = 0; start < sourced.length; start += BATCH) {
      const rows = await tx.division.findMany({
        where: { sourceKey: { in: sourced.slice(start, start + BATCH) } },
        select: SELECT,
      });
      for (const row of rows) found.set(row.sourceKey!, row);
    }
    return found;
  }

  /** The key a row is known by here, for its parent's key in `read`. */
  function keyOf(row: Located): string {
    if (row.level === "COUNTRY" && row.countryCode) return `country:${row.countryCode}`;
    if (row.level === "PROVINCE" && row.isoCode && keyOfIso.has(row.isoCode)) {
      return keyOfIso.get(row.isoCode)!;
    }
    // A place the pack does not know (one an operator made) can only differ.
    return row.sourceKey ?? `id:${row.id}`;
  }

  /** What the tree holds for `keys`, in the definition's fields. */
  async function readFields(tx: ReferenceTx, keys: Iterable<string>) {
    const located = await locate(tx, keys);
    const rows = [...located.values()];
    const parentIds = [...new Set(rows.flatMap((row) => (row.parentId ? [row.parentId] : [])))];
    const parents = new Map(
      (await tx.division.findMany({ where: { id: { in: parentIds } }, select: SELECT })).map(
        (row) => [row.id, row],
      ),
    );
    const names = await translationsFor(
      tx,
      rows.map((row) => row.id),
    );
    const result = new Map<string, ReferenceFields>();
    for (const [key, row] of located) {
      if (key === countryKey) continue;
      const parent = row.parentId ? parents.get(row.parentId) : undefined;
      result.set(key, {
        level: row.level,
        parentKey: parent ? keyOf(parent) : null,
        name: row.name,
        translations: names.get(row.id) ?? {},
        latitude: fromDecimal(row.latitude),
        longitude: fromDecimal(row.longitude),
      });
    }
    return result;
  }

  async function translationsFor(tx: ReferenceTx, ids: readonly string[]) {
    const byId = new Map<string, Record<string, string>>();
    for (let start = 0; start < ids.length; start += BATCH) {
      const rows = await tx.translation.findMany({
        where: {
          entityType: "division",
          field: "name",
          entityId: { in: ids.slice(start, start + BATCH) },
        },
        select: { entityId: true, locale: true, value: true },
        orderBy: { locale: "asc" },
      });
      for (const row of rows) {
        const names = byId.get(row.entityId) ?? {};
        names[row.locale] = row.value;
        byId.set(row.entityId, names);
      }
    }
    return byId;
  }

  async function writeTranslations(tx: ReferenceTx, id: string, names: Record<string, string>) {
    await tx.translation.deleteMany({
      where: { entityType: "division", entityId: id, field: "name" },
    });
    const data = Object.entries(names).map(([locale, value]) => ({
      entityType: "division",
      entityId: id,
      field: "name",
      locale,
      value,
    }));
    if (data.length > 0) await tx.translation.createMany({ data });
  }

  return defineReferenceData({
    key: packDefinitionKey(pack),
    owner: "kernel",
    description: `Division pack ${pack.key}: ${pack.title.en}.`,
    since: "1.0.0",
    converge: ["level"],
    default: [...FIELDS],
    async rows(_context, tx) {
      // A bound province keeps the kernel's base name and coordinates: they are
      // declared as what the row already holds, so only its translations are the pack's.
      const bound = await locate(tx, isoOf.keys());
      // A place the pack took over (an operator's, or an import's with
      // `adopt`) is declared as what it holds: the operator's data wins, on
      // this version and every later one. It has the pack's key and no pack mark.
      const sourced = pack.rows.filter((row) => !row.iso).map((row) => row.key);
      const adoptedKeys: string[] = [];
      for (let start = 0; start < sourced.length; start += BATCH) {
        const found = await tx.division.findMany({
          where: { sourceKey: { in: sourced.slice(start, start + BATCH) }, packKey: null },
          select: { sourceKey: true },
        });
        adoptedKeys.push(...found.map((row) => row.sourceKey!));
      }
      const adopted =
        adoptedKeys.length > 0
          ? await readFields(tx, adoptedKeys)
          : new Map<string, ReferenceFields>();
      return pack.rows.map((row): ReferenceRow => {
        const own = adopted.get(row.key);
        if (own) return { key: row.key, fields: own };
        const kernel = row.iso ? bound.get(row.key) : undefined;
        return {
          key: row.key,
          fields: {
            level: row.level,
            parentKey: row.parent,
            name: kernel ? kernel.name : row.names.en!,
            translations: translationsOf(row.names),
            latitude: kernel ? fromDecimal(kernel.latitude) : coordinate(row.lat),
            longitude: kernel ? fromDecimal(kernel.longitude) : coordinate(row.lng),
          },
        };
      });
    },
    store: {
      // A row the ledger never saw (a kernel province the pack binds, or a place
      // retired by an uninstall and found again) is the pack's to name while it
      // has no names in other languages: there is no operator's edit to lose.
      pristine: (current) =>
        Object.keys((current.translations as object | null) ?? {}).length === 0,
      read: readFields,
      async create(tx, row) {
        await this.createMany!(tx, [row]);
      },
      async createMany(tx, rows) {
        const own = new Map<string, PackRow>(pack.rows.map((row) => [row.key, row]));
        const conflicts: PackConflict[] = [];
        const kept: string[] = [];
        const placed = await locate(tx, [
          countryKey,
          ...rows.map((row) => row.fields.parentKey as string),
        ]);
        for (const tier of TIERS) {
          const inTier = rows.filter((row) => tier.includes(row.fields.level as PackLevel));
          for (let start = 0; start < inTier.length; start += BATCH) {
            const batch = inTier.slice(start, start + BATCH).map((row) => {
              const parentKey = row.fields.parentKey as string;
              const parent = placed.get(parentKey);
              if (!parent) {
                throw new Error(
                  `Division pack ${pack.key}: ${row.key}'s parent ${parentKey} is not in the tree.`,
                );
              }
              return { row, parent };
            });
            // A place an operator already made under the same parent, with the
            // same name, is adopted rather than duplicated: it gains the pack's
            // key and stays the operator's (no pack mark, its own names, and a
            // ledger entry that says so). One that already carries ANOTHER key is
            // never re-keyed without being asked, which would cut it from
            // whatever wrote it: every such place is collected, and the install
            // is refused naming them all. With `adopt`, one a spreadsheet import
            // made is taken over; another pack's never is.
            const taken = await tx.division.findMany({
              where: {
                OR: batch.map(({ row, parent }) => ({
                  parentId: parent.id,
                  level: row.fields.level as PackLevel,
                  name: row.fields.name as string,
                })),
              },
              select: SELECT,
            });
            const takenBy = new Map(
              taken.map((row) => [`${row.parentId}|${row.level}|${row.name}`, row]),
            );
            const fresh: typeof batch = [];
            for (const entry of batch) {
              const existing = takenBy.get(
                `${entry.parent.id}|${String(entry.row.fields.level)}|${String(entry.row.fields.name)}`,
              );
              if (!existing) {
                fresh.push(entry);
                continue;
              }
              const imported = existing.sourceKey?.startsWith(IMPORTED_PREFIX) ?? false;
              if (existing.sourceKey !== null && !(options.adopt && imported)) {
                conflicts.push({
                  key: entry.row.key,
                  name: existing.name,
                  level: existing.level,
                  heldBy: existing.sourceKey,
                });
                // Placed all the same, so the rows under it are checked too.
                placed.set(entry.row.key, existing);
                continue;
              }
              await tx.division.update({
                where: { id: existing.id },
                data: {
                  sourceKey: entry.row.key,
                  // Only what the operator's place lacks.
                  ...(existing.latitude === null && existing.longitude === null
                    ? {
                        latitude: entry.row.fields.latitude as number | null,
                        longitude: entry.row.fields.longitude as number | null,
                      }
                    : {}),
                },
              });
              if (options.adopt) {
                await fillMissingNames(
                  tx,
                  existing.id,
                  entry.row.fields.translations as Record<string, string>,
                );
              }
              if (imported) {
                // The import's key still finds the place, through this entry.
                const alias = {
                  definition: ADOPTED_LEDGER,
                  rowKey: existing.sourceKey!.slice(IMPORTED_PREFIX.length),
                };
                const data = { owner: "kernel", hash: entry.row.key, appliedVersion: pack.version };
                await tx.referenceDataLedger.upsert({
                  where: { definition_rowKey: alias },
                  create: { ...alias, ...data },
                  update: data,
                });
              }
              kept.push(entry.row.key);
              placed.set(entry.row.key, { ...existing, sourceKey: entry.row.key });
            }
            if (fresh.length === 0) continue;
            const created = await tx.division.createManyAndReturn({
              data: fresh.map(({ row, parent }) => ({
                parentId: parent.id,
                level: row.fields.level as PackLevel,
                name: row.fields.name as string,
                ...childPathDepth(parent),
                isoCode: own.get(row.key)?.iso ?? null,
                latitude: row.fields.latitude as number | null,
                longitude: row.fields.longitude as number | null,
                sourceKey: row.key,
                packKey: pack.key,
              })),
              select: SELECT,
            });
            const translations: Prisma.TranslationCreateManyInput[] = [];
            created.forEach((division, index) => {
              const { row } = fresh[index]!;
              placed.set(row.key, division);
              for (const [locale, value] of Object.entries(
                row.fields.translations as Record<string, string>,
              )) {
                translations.push({
                  entityType: "division",
                  entityId: division.id,
                  field: "name",
                  locale,
                  value,
                });
              }
            });
            for (let at = 0; at < translations.length; at += BATCH) {
              await tx.translation.createMany({ data: translations.slice(at, at + BATCH) });
            }
          }
        }
        if (conflicts.length > 0) throw new PackConflicts(pack.key, conflicts);
        return { kept };
      },
      async update(tx, key, fields) {
        const row = (await locate(tx, [key])).get(key);
        if (!row) throw new Error(`Division pack ${pack.key}: ${key} is not there to update.`);
        if ("parentKey" in fields) {
          const parentKey = fields.parentKey as string;
          const parent = (await locate(tx, [parentKey])).get(parentKey);
          if (!parent) {
            throw new Error(
              `Division pack ${pack.key}: ${key} would move under ${parentKey}, which is not in the tree.`,
            );
          }
          await moveSubtree(tx, row, parent);
        }
        const data: Prisma.DivisionUpdateInput = {};
        if ("name" in fields) data.name = fields.name as string;
        if ("latitude" in fields) data.latitude = fields.latitude as number | null;
        if ("longitude" in fields) data.longitude = fields.longitude as number | null;
        if (Object.keys(data).length > 0) await tx.division.update({ where: { id: row.id }, data });
        if ("translations" in fields) {
          await writeTranslations(tx, row.id, fields.translations as Record<string, string>);
        }
      },
      async afterCommit(client: PrismaClient, changed) {
        // A cached translation of a place whose names moved must not outlive the commit.
        const located = await locate(client, changed.updated);
        for (const row of located.values()) await bustEntityTranslations("division", row.id);
      },
    },
  });
}

/**
 * Put `row` under `parent`, with every place below it: the paths and depths of
 * the whole subtree follow, in two statements. Only a newer version of a pack
 * moves a place, and only one nobody touched; the divisions import moves one
 * the same way, for the same reason.
 */
export async function moveSubtree(
  tx: ReferenceTx,
  row: Pick<Located, "id" | "path" | "depth">,
  parent: Pick<Located, "id" | "path" | "depth">,
): Promise<void> {
  const target = childPathDepth(parent);
  const oldPrefix = descendantPrefix(row);
  const newPrefix = descendantPrefix({ id: row.id, path: target.path });
  const delta = target.depth - row.depth;
  await tx.division.update({
    where: { id: row.id },
    data: { parentId: parent.id, path: target.path, depth: target.depth },
  });
  await tx.$executeRaw`
    UPDATE "divisions"
       SET "path" = ${newPrefix}::text || substring("path" from ${oldPrefix.length + 1}::int),
           "depth" = "depth" + ${delta}::int
     WHERE "path" LIKE ${`${oldPrefix}%`}::text
  `;
}
