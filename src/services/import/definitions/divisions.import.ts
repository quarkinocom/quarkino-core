import type { Prisma } from "../../../generated/prisma/client.js";
import { fieldsHash, readLedgerRow, recordLedger } from "../../../data/reference/ledger.js";
import { bustEntityTranslations } from "../../../lib/cache/translation-cache.js";
import { buildVersion } from "../../../version.js";
import {
  divisionsExport,
  IMPORTED_KEY_PREFIX,
  nameColumnKey,
} from "../../export/definitions/divisions.export.js";
import { ADOPTED_LEDGER, moveSubtree } from "../../geo/packs/apply.js";
import {
  coordinateFits,
  isoFits,
  isPlaceName,
  MAX_PLACE_NAME,
  PACK_LEVELS,
  requiredNameLocales,
  sitsBelow,
  type PackLevel,
} from "../../geo/packs/format.js";
import { lockTree } from "../../../repositories/geo/division.repository.js";
import { nextSortOrder } from "../../../utils/ordering.js";
import { ancestorIdsFromPath, childPathDepth } from "../../tree/materialized-path.js";
import { defineImporter } from "../define.js";
import { ImportRowRefusal } from "../row-refusal.js";
import type { ImportCellError, ImportRunContext, ImportValue, MatchResult } from "../types.js";

/**
 * An operator's own places, loaded from a spreadsheet: one row a place, with
 * its key, its parent, its level, its names and, when known, its ISO code and
 * coordinates.
 *
 * ## The same rules as a division pack
 *
 * A row is checked by the functions `geo/packs/format.ts` checks a pack's rows
 * with: a level below a country, strictly deeper than its parent's by the
 * pack's ranks (a town does not sit under a city), a Persian name for a place
 * in Iran, an ISO code on a province only and under its country, coordinates in
 * range. A file is a pack an operator wrote, and is held to the pack's rules.
 *
 * ## A key, and what it is stored as
 *
 * The operator's key is stored as `custom:<key>` in `Division.sourceKey`, the
 * prefix the schema reserves for a spreadsheet, so a file cannot name a pack's
 * place (`wd:…`, `gn:…`) as its own and rewrite it. A key is lower-case letters,
 * digits, `.`, `_` and `-`, which keeps it apart from what a parent may also be:
 * a country code (`IR`), an ISO code (`IR-23`) or a pack's key (`wd:Q3616`).
 *
 * ## An operator's edit survives a re-import
 *
 * As a pack's does, and by the same ledger (`data/reference/ledger.ts`): what
 * the import last wrote to a place is remembered as a hash, and a later file
 * changes the place only while it still holds what the import wrote. A place
 * edited in the panel since, or one the operator deleted, is left as it is and
 * the row counts as skipped: the reference-data engine's `customised` and
 * `deletedByOperator`. Rows are decided one at a time here, so the decision
 * table is the engine's, applied per row inside the row's own transaction
 * rather than by `applyReferenceData`, which commits a transaction of its own
 * and would make the dry run write.
 *
 * ## A place that is already there is bound, not duplicated
 *
 * A province whose ISO code is a province's already in the tree (the kernel's,
 * mostly), and a place with the row's name under the same parent that no key
 * names (one typed into the panel), are BOUND: they gain the row's key, so the
 * rows under them find them, and nothing else of theirs changes but their names
 * in other languages, and those only while they have none (the packs' rule for
 * the kernel's provinces). The base name and the coordinates stay the tree's.
 * A place another key already names is not taken over: the row is refused.
 *
 * ## A key twice in one file
 *
 * The second row is refused. Rows are validated one at a time, so the keys a
 * run has seen are kept by the run's scope object, which the engine hands to
 * every row of one preview or one apply (`preview.ts`, `apply.ts`) and to no
 * other run.
 */

/** The ledger's definitions: the places this import created, and the ones it bound. */
export const DIVISION_IMPORT_LEDGER = {
  created: "division-imports.places",
  bound: "division-imports.bound",
} as const;
const OWNER = "kernel";

const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;
const ISO_CODE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const PACK_ROW_KEY = /^(?:wd:Q[1-9][0-9]*|gn:[1-9][0-9]*)$/;

const PLACE_SELECT = {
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

type Place = Prisma.DivisionGetPayload<{ select: typeof PLACE_SELECT }>;
type Tx = Prisma.TransactionClient;

const seenByRun = new WeakMap<object, Set<string>>();

const ERR = (
  column: string,
  key: string,
  value: ImportValue | number | undefined,
): ImportCellError => ({
  column,
  key: `transfer.import.division.${key}`,
  value: value instanceof Date ? value.toISOString() : value == null ? "" : String(value),
});

function text(value: ImportValue | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

const storedKey = (key: string) => `${IMPORTED_KEY_PREFIX}${key}`;

/** The pack key a pack's install gave this import's place when it adopted it, if one did. */
async function adoptedKey(tx: Tx, key: string): Promise<string | null> {
  const entry = await tx.referenceDataLedger.findUnique({
    where: { definition_rowKey: { definition: ADOPTED_LEDGER, rowKey: key } },
    select: { hash: true },
  });
  return entry?.hash ?? null;
}

/** This import's place for a key: by its own key, or by the pack's that adopted it. */
async function byImportKey(tx: Tx, key: string): Promise<Place | null> {
  const own = await tx.division.findUnique({
    where: { sourceKey: storedKey(key) },
    select: PLACE_SELECT,
  });
  if (own) return own;
  const adopted = await adoptedKey(tx, key);
  return adopted
    ? tx.division.findUnique({ where: { sourceKey: adopted }, select: PLACE_SELECT })
    : null;
}

function levelOf(values: Record<string, ImportValue>): PackLevel | null {
  const level = text(values.level).toUpperCase();
  return (PACK_LEVELS as readonly string[]).includes(level) ? (level as PackLevel) : null;
}

/** The place a parent reference names, by the four forms a parent may take. */
async function findParent(tx: Tx, reference: string): Promise<Place | null> {
  if (COUNTRY_CODE.test(reference)) {
    return tx.division.findFirst({
      where: { level: "COUNTRY", countryCode: reference },
      select: PLACE_SELECT,
    });
  }
  if (ISO_CODE.test(reference)) {
    return tx.division.findFirst({
      where: { level: "PROVINCE", isoCode: reference },
      orderBy: { createdAt: "asc" },
      select: PLACE_SELECT,
    });
  }
  if (PACK_ROW_KEY.test(reference)) {
    return tx.division.findUnique({ where: { sourceKey: reference }, select: PLACE_SELECT });
  }
  return byImportKey(tx, reference);
}

/** The country a place is in: its own code, or its country ancestor's. */
async function countryOf(tx: Tx, place: Place): Promise<string | null> {
  if (place.level === "COUNTRY") return place.countryCode;
  const country = await tx.division.findFirst({
    where: { id: { in: ancestorIdsFromPath(place.path) }, level: "COUNTRY" },
    select: { countryCode: true },
  });
  return country?.countryCode ?? null;
}

/** The locales a file names places in: one per `name_<locale>` column it carries. */
function localesOf(values: Record<string, ImportValue>): string[] {
  return Object.keys(values)
    .filter((key) => key.startsWith("name_"))
    .map((key) => key.slice("name_".length))
    .sort();
}

function coordinate(value: ImportValue | undefined): number | null {
  return typeof value === "number" ? Number(value.toFixed(6)) : null;
}

const fromDecimal = (value: Prisma.Decimal | null) =>
  value === null ? null : Number(value.toString());

/** What a row says a place is, in the shape a place is compared and hashed in. */
interface Wanted {
  key: string;
  parent: Place;
  fields: {
    parentId: string;
    level: PackLevel;
    name: string;
    isoCode: string | null;
    latitude: number | null;
    longitude: number | null;
    translations: Record<string, string>;
  };
  locales: string[];
}

const CREATED_FIELDS = [
  "parentId",
  "level",
  "name",
  "isoCode",
  "latitude",
  "longitude",
  "translations",
] as const;
/** A bound place is the tree's but for its names in other languages. */
const BOUND_FIELDS = ["translations"] as const;

async function translationsOf(
  tx: Tx,
  id: string,
  locales: readonly string[],
): Promise<Record<string, string>> {
  if (locales.length === 0) return {};
  const rows = await tx.translation.findMany({
    where: { entityType: "division", entityId: id, field: "name", locale: { in: [...locales] } },
    select: { locale: true, value: true },
    orderBy: { locale: "asc" },
  });
  return Object.fromEntries(rows.map((row) => [row.locale, row.value]));
}

async function stateOf(tx: Tx, place: Place, locales: readonly string[]) {
  return {
    parentId: place.parentId,
    level: place.level,
    name: place.name,
    isoCode: place.isoCode,
    latitude: fromDecimal(place.latitude),
    longitude: fromDecimal(place.longitude),
    translations: await translationsOf(tx, place.id, locales),
  };
}

async function writeTranslations(
  tx: Tx,
  id: string,
  locales: readonly string[],
  names: Record<string, string>,
): Promise<void> {
  await tx.translation.deleteMany({
    where: { entityType: "division", entityId: id, field: "name", locale: { in: [...locales] } },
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

async function wantedFrom(values: Record<string, ImportValue>, tx: Tx): Promise<Wanted> {
  const key = text(values.key);
  const parent = await findParent(tx, text(values.parent));
  // validateRow refused every row whose parent is not found or whose level is not one.
  if (!parent) throw new ImportRowRefusal([ERR("parent", "unknown_parent", values.parent)]);
  const locales = localesOf(values);
  const translations: Record<string, string> = {};
  for (const locale of locales) {
    const name = text(values[nameColumnKey(locale)]);
    if (name) translations[locale] = name;
  }
  const iso = text(values.iso);
  return {
    key,
    parent,
    locales,
    fields: {
      parentId: parent.id,
      level: levelOf(values)!,
      name: text(values.name),
      isoCode: iso || null,
      latitude: coordinate(values.latitude),
      longitude: coordinate(values.longitude),
      translations,
    },
  };
}

async function record(
  tx: Tx,
  definition: string,
  key: string,
  hash: string | null,
  known: boolean,
): Promise<void> {
  await recordLedger(
    tx,
    { definition, owner: OWNER, rowKey: key, hash, version: buildVersion() },
    known,
  );
}

/** Refuse a row whose name another place under the same parent already has. */
async function assertNameFree(tx: Tx, wanted: Wanted, except: string | null): Promise<void> {
  const taken = await tx.division.findFirst({
    where: {
      parentId: wanted.fields.parentId,
      level: wanted.fields.level,
      name: wanted.fields.name,
      ...(except ? { id: { not: except } } : {}),
    },
    select: { id: true },
  });
  if (taken) throw new ImportRowRefusal([ERR("name", "name_taken", wanted.fields.name)]);
}

async function createPlace(tx: Tx, wanted: Wanted) {
  const { fields } = wanted;
  const created = await tx.division.create({
    data: {
      parentId: fields.parentId,
      level: fields.level,
      name: fields.name,
      ...childPathDepth(wanted.parent),
      // Last among its siblings, as a place added in the panel is.
      sortOrder: await nextSortOrder(tx, tx.division, { parentId: fields.parentId }),
      isoCode: fields.isoCode,
      latitude: fields.latitude,
      longitude: fields.longitude,
      sourceKey: storedKey(wanted.key),
    },
    select: { id: true },
  });
  await writeTranslations(tx, created.id, wanted.locales, fields.translations);
  await record(
    tx,
    DIVISION_IMPORT_LEDGER.created,
    wanted.key,
    fieldsHash(fields, CREATED_FIELDS),
    false,
  );
  return { action: "create" as const, recordId: created.id, model: "Division" };
}

/** Write what a row says to a place this import created, which nobody has edited since. */
async function updateCreated(tx: Tx, place: Place, wanted: Wanted): Promise<void> {
  const { fields } = wanted;
  if (fields.level !== place.level) {
    const children = await tx.division.findMany({
      where: { parentId: place.id },
      select: { level: true },
    });
    if (children.some((child) => !sitsBelow(child.level as PackLevel, fields.level))) {
      throw new ImportRowRefusal([ERR("level", "level_above_children", fields.level)]);
    }
  }
  if (fields.isoCode && fields.isoCode !== place.isoCode) {
    const taken = await tx.division.findFirst({
      where: { level: "PROVINCE", isoCode: fields.isoCode, id: { not: place.id } },
      select: { id: true },
    });
    if (taken) throw new ImportRowRefusal([ERR("iso", "iso_taken", fields.isoCode)]);
  }
  if (
    fields.name !== place.name ||
    fields.parentId !== place.parentId ||
    fields.level !== place.level
  ) {
    await assertNameFree(tx, wanted, place.id);
  }
  if (fields.parentId !== place.parentId) await moveSubtree(tx, place, wanted.parent);
  await tx.division.update({
    where: { id: place.id },
    data: {
      level: fields.level,
      name: fields.name,
      isoCode: fields.isoCode,
      latitude: fields.latitude,
      longitude: fields.longitude,
    },
  });
  await writeTranslations(tx, place.id, wanted.locales, fields.translations);
}

/** The reason keys a skipped row carries, in `division-imports.ts`. */
export const DIVISION_SKIP = {
  unchanged: "transfer.import.division.skip.unchanged",
  edited: "transfer.import.division.skip.edited",
  ownNames: "transfer.import.division.skip.own_names",
  deleted: "transfer.import.division.skip.deleted",
  deletedWithParent: "transfer.import.division.skip.deleted_with_parent",
  adopted: "transfer.import.division.skip.adopted",
} as const;

const COLUMN_OF: Record<string, string> = {
  parentId: "parent",
  level: "level",
  name: "name",
  isoCode: "iso",
  latitude: "latitude",
  longitude: "longitude",
};

/** The first column the place and the row disagree on: what the operator's edit kept. */
function differingColumn(
  current: Awaited<ReturnType<typeof stateOf>>,
  wanted: Wanted["fields"],
  owned: readonly string[],
): string {
  for (const field of owned) {
    if (field === "translations") {
      const locale = [
        ...new Set([...Object.keys(current.translations), ...Object.keys(wanted.translations)]),
      ]
        .sort()
        .find((at) => (current.translations[at] ?? "") !== (wanted.translations[at] ?? ""));
      if (locale) return nameColumnKey(locale);
      continue;
    }
    const name = field as Exclude<keyof Wanted["fields"], "translations">;
    if (JSON.stringify(current[name]) !== JSON.stringify(wanted[name])) return COLUMN_OF[field]!;
  }
  return "key";
}

/**
 * A row whose place is there: the engine's decision table, for one row.
 *
 * | The place                                   | What the row does                                  |
 * | ------------------------------------------- | -------------------------------------------------- |
 * | already what the row says                   | nothing (`skip`), and the key, if it had none      |
 * | as the import last wrote it, or never named | what the row says (`update`)                       |
 * | edited since the import wrote it            | nothing (`skip`), and the key, if it had none      |
 */
async function applyToExisting(tx: Tx, place: Place, wanted: Wanted) {
  const key = storedKey(wanted.key);
  if (place.sourceKey !== null && place.sourceKey === (await adoptedKey(tx, wanted.key))) {
    // A pack's install took the place over: the pack names it now, and the
    // operator's names it kept are edited in the panel.
    return {
      action: "skip" as const,
      recordId: place.id,
      model: "Division",
      reason: { key: DIVISION_SKIP.adopted, column: "key" },
    };
  }
  if (place.sourceKey !== null && place.sourceKey !== key) {
    // Found by its ISO code, and another key (or a pack) already names it.
    throw new ImportRowRefusal([ERR("iso", "iso_taken", place.isoCode)]);
  }
  const ledger = await readLedgerRow(
    tx,
    [DIVISION_IMPORT_LEDGER.created, DIVISION_IMPORT_LEDGER.bound],
    wanted.key,
  );
  const created = ledger.get(DIVISION_IMPORT_LEDGER.created);
  const bound = !created;
  const definition = bound ? DIVISION_IMPORT_LEDGER.bound : DIVISION_IMPORT_LEDGER.created;
  const entry = ledger.get(definition);
  const owned = bound ? BOUND_FIELDS : CREATED_FIELDS;

  const current = await stateOf(tx, place, wanted.locales);
  const now = fieldsHash(current, owned);
  const target = fieldsHash(wanted.fields, owned);
  const needsKey = place.sourceKey !== key;
  const bind = async () => {
    if (needsKey) await tx.division.update({ where: { id: place.id }, data: { sourceKey: key } });
  };
  const result = (action: "update" | "skip", reason: { key: string; column: string }) =>
    needsKey
      ? { action: "update" as const, recordId: place.id, model: "Division" }
      : { action, recordId: place.id, model: "Division", reason };

  if (now === target) {
    await bind();
    if (!entry || entry.hash !== target) await record(tx, definition, wanted.key, target, !!entry);
    return result("skip", { key: DIVISION_SKIP.unchanged, column: "key" });
  }
  // Untouched since the import wrote it, or bound for the first time with no
  // names in other languages: there is no operator's edit to lose.
  const untouched = entry
    ? entry.hash !== null && entry.hash === now
    : bound && Object.keys(current.translations).length === 0;
  if (!untouched) {
    // Edited since, or someone else's names: never overwritten. Remembered as
    // "not ours" (a null hash) so a later file does not take it for ours.
    await bind();
    if (!entry) await record(tx, definition, wanted.key, null, false);
    return result("skip", {
      key: bound ? DIVISION_SKIP.ownNames : DIVISION_SKIP.edited,
      column: differingColumn(current, wanted.fields, owned),
    });
  }

  if (bound) {
    await writeTranslations(tx, place.id, wanted.locales, wanted.fields.translations);
  } else {
    await updateCreated(tx, place, wanted);
  }
  await bind();
  await record(tx, definition, wanted.key, target, !!entry);
  await bustEntityTranslations("division", place.id);
  return { action: "update" as const, recordId: place.id, model: "Division" };
}

/** Whether the import wrote a place with this key and it is no longer there. */
async function deletedByOperator(tx: Tx, key: string): Promise<boolean> {
  if (await byImportKey(tx, key)) return false;
  const ledger = await readLedgerRow(
    tx,
    [DIVISION_IMPORT_LEDGER.created, DIVISION_IMPORT_LEDGER.bound],
    key,
  );
  return ledger.size > 0;
}

/** Past this many rows an all-or-nothing apply of places is refused unless acknowledged. */
export const DIVISIONS_BLOCKING_APPLY_ROWS = 2_000;

export const divisionsImport = defineImporter(
  {
    key: "geo.divisions",
    label: "Places",
    labelKey: "kernel_transfer.import.geo_divisions.label",
    description:
      "Load your own places from a spreadsheet: provinces, cities, towns and neighbourhoods, " +
      "each with a key of yours, its parent's key (or a country code, a province's ISO code or " +
      "a pack's key), its level, its name in English and in each other enabled language, and, " +
      "when known, a province's ISO code and the coordinates. A re-import updates by key, and " +
      "leaves a place edited in the panel since as it is. A province whose ISO code is already " +
      "in the tree is bound to that province: it takes the file's names in other languages " +
      "while it has none, and keeps its own English name and coordinates.",
    descriptionKey: "kernel_transfer.import.geo_divisions.description",
    exporterKey: "geo.divisions",
    // Creating places, which is what a file mostly does. An operator trusted to
    // add a town by hand may add a spreadsheet of them; a pack is its own right.
    permission: "divisions.create",
    instanceOnly: true,
    readOnly: [],
    // An all-or-nothing apply keeps every place it renames or keys locked
    // until its last row, and an address save checks its place's row: past
    // this, customers would wait for it. 2,000 rows measured 11.5 s
    // (scripts/perf/import-divisions.ts), well inside the 30 s it allows.
    blockingApply: {
      rows: DIVISIONS_BLOCKING_APPLY_ROWS,
      messageKey: "transfer.import.division.blocking_apply",
    },
    match: {
      columns: ["key"],
      find: async (values, context): Promise<MatchResult> => {
        const key = text(values.key);
        const byKey = await byImportKey(context.tx, key);
        if (byKey) return { kind: "matched", id: byKey.id };
        const iso = text(values.iso);
        if (iso && levelOf(values) === "PROVINCE") {
          const province = await context.tx.division.findFirst({
            where: { level: "PROVINCE", isoCode: iso },
            orderBy: { createdAt: "asc" },
            select: { id: true },
          });
          if (province) return { kind: "matched", id: province.id };
        }
        // The tree is the instance's, not an organisation's: nothing is out of scope.
        return { kind: "none" };
      },
    },
    validateRow: async (values, context: ImportRunContext) => {
      const errors: ImportCellError[] = [];
      const key = text(values.key);
      if (!key) errors.push(ERR("key", "key_required", ""));
      else if (!KEY.test(key)) errors.push(ERR("key", "key_invalid", key));
      else {
        const seen = seenByRun.get(context.scope) ?? new Set<string>();
        seenByRun.set(context.scope, seen);
        if (seen.has(key)) errors.push(ERR("key", "duplicate_key", key));
        seen.add(key);
      }

      const level = levelOf(values);
      if (!level) errors.push(ERR("level", "level_invalid", values.level));

      const name = text(values.name);
      if (!name) errors.push(ERR("name", "name_required", ""));
      else if (!isPlaceName(name)) errors.push(ERR("name", "name_too_long", MAX_PLACE_NAME));
      for (const locale of localesOf(values)) {
        const column = nameColumnKey(locale);
        if (text(values[column]).length > MAX_PLACE_NAME) {
          errors.push(ERR(column, "name_too_long", MAX_PLACE_NAME));
        }
      }

      for (const [column, axis] of [
        ["latitude", "lat"],
        ["longitude", "lng"],
      ] as const) {
        const value = values[column];
        if (value !== null && value !== undefined && !coordinateFits(axis, value)) {
          errors.push(ERR(column, "coordinate_out_of_range", value));
        }
      }

      // A place this import wrote and an operator deleted is skipped by `apply`,
      // whatever its parent: the parent may have been deleted with it.
      if (KEY.test(key) && (await deletedByOperator(context.tx, key))) return errors;

      const reference = text(values.parent);
      const iso = text(values.iso);
      if (!reference) {
        errors.push(ERR("parent", "parent_required", ""));
        return errors;
      }
      if (reference === key) {
        errors.push(ERR("parent", "parent_is_self", reference));
        return errors;
      }
      const parent = await findParent(context.tx, reference);
      if (!parent || parent.level === "CONTINENT") {
        errors.push(ERR("parent", "unknown_parent", reference));
        return errors;
      }
      if (!level) return errors;
      if (!sitsBelow(level, parent.level)) {
        errors.push(ERR("level", "level_not_deeper", `${level} / ${parent.level}`));
      }
      const country = await countryOf(context.tx, parent);
      for (const locale of country ? requiredNameLocales(country) : []) {
        const column = nameColumnKey(locale);
        if (!text(values[column])) errors.push(ERR(column, "name_required_in_locale", locale));
      }
      if (iso && (!ISO_CODE.test(iso) || !country || !isoFits(iso, level, country))) {
        errors.push(ERR("iso", "iso_invalid", iso));
      }
      return errors;
    },
    apply: async (values, existing, context) => {
      const tx = context.tx;
      // The panel's lock for the tree (F-324): a place made or moved here takes
      // the path its parent has once a move in the panel has finished.
      // Not while previewing: the preview writes nothing that stays, and a long
      // one would hold every panel edit of the tree until it ended.
      if (!context.previewing) await lockTree(tx);
      // The import wrote this place and it is gone: an operator deleted it, and
      // a file does not bring it back (the engine's `deletedByOperator`).
      if (!existing && (await deletedByOperator(tx, text(values.key)))) {
        // Deleted with its parent when the parent is one of this import's
        // places that is gone too: the operator removed the branch, not the leaf.
        const parent = text(values.parent);
        const withParent = KEY.test(parent) && (await deletedByOperator(tx, parent));
        return {
          action: "skip",
          recordId: "",
          model: "Division",
          reason: withParent
            ? { key: DIVISION_SKIP.deletedWithParent, column: "parent" }
            : { key: DIVISION_SKIP.deleted, column: "key" },
        };
      }
      const wanted = await wantedFrom(values, tx);
      if (existing) {
        const place = await tx.division.findUniqueOrThrow({
          where: { id: existing.id },
          select: PLACE_SELECT,
        });
        return applyToExisting(tx, place, wanted);
      }

      // A place typed into the panel under the same parent, with the same name,
      // is bound rather than duplicated. One another key names is refused.
      const same = await tx.division.findFirst({
        where: {
          parentId: wanted.fields.parentId,
          level: wanted.fields.level,
          name: wanted.fields.name,
        },
        select: PLACE_SELECT,
      });
      if (same) {
        if (same.sourceKey !== null) {
          throw new ImportRowRefusal([ERR("name", "name_taken", wanted.fields.name)]);
        }
        return applyToExisting(tx, same, wanted);
      }
      const result = await createPlace(tx, wanted);
      await bustEntityTranslations("division", result.recordId);
      return result;
    },
    model: "Division",
  },
  divisionsExport,
);
