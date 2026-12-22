import { claimed } from "../../database/record-version.js";
import { itemMemberJsonPath } from "../../services/fields/capabilities/repeatable.js";
import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { SpecKeyType } from "../../generated/prisma/client.js";

/**
 * Specs repository (M15). A `SpecForm` is a named template of ordered
 * `SpecGroup`s, each holding ordered typed `SpecKey`s. An entry's filled data is
 * an `EntrySpec` (the resolved-form snapshot + per-entry hide-lists) plus a set
 * of `SpecValue` rows. `SpecValue.entryId` is denormalized so the single-sheet
 * read (`WHERE entry_id = ?`) and the compare matrix (`WHERE entry_id IN (…)`)
 * are single indexed queries.
 *
 * `sortOrder` is always server-set (appended after the last sibling on create,
 * the array index on reorder), never trusted from the client.
 *
 * 🔴 "Append-at-end" was written here before it was true (#903). Both creates
 * took their index from `count()`, which is the number of siblings and not one
 * past the highest — the two agree exactly until the first delete, after which a
 * create is handed a position a live row already holds.
 */

export interface SpecFormScalarData {
  key?: string;
  name?: string;
  description?: string | null;
  isActive?: boolean;
}

export interface SpecGroupScalarData {
  name?: string;
  description?: string | null;
  isActive?: boolean;
}

export interface SpecKeyScalarData {
  key?: string;
  label?: string;
  type?: SpecKeyType;
  unit?: string | null;
  options?: Prisma.InputJsonValue;
  config?: Prisma.InputJsonValue;
  /** The named shape a GROUP key's members came from (M58 T58.4). */
  fieldSetKey?: string | null;
  isActive?: boolean;
}

/** A form with its (optionally active-only) groups → keys, both sortOrder-ordered. */
export type AssembledSpecForm = Prisma.SpecFormGetPayload<{
  include: { groups: { include: { keys: true } } };
}>;

function toFormWrite(data: SpecFormScalarData) {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

function toGroupWrite(data: SpecGroupScalarData) {
  return {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

function toKeyWrite(data: SpecKeyScalarData) {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.unit !== undefined ? { unit: data.unit } : {}),
    ...(data.options !== undefined ? { options: data.options } : {}),
    ...(data.config !== undefined ? { config: data.config } : {}),
    ...(data.fieldSetKey !== undefined ? { fieldSetKey: data.fieldSetKey } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

// --- SpecForm ---------------------------------------------------------

export async function listFormsPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.SpecFormWhereInput;
  orderBy?: Prisma.SpecFormOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.specForm.findMany({ where, orderBy: orderBy ?? { createdAt: "asc" }, skip, take }),
    prisma.specForm.count({ where }),
  ]);
  return { rows, total };
}

export function findFormById(id: string) {
  return prisma.specForm.findUnique({ where: { id } });
}

export function findFormByKey(key: string) {
  return prisma.specForm.findUnique({ where: { key } });
}

export function createForm(data: SpecFormScalarData & { key: string; name: string }) {
  return prisma.specForm.create({ data: toFormWrite(data) as Prisma.SpecFormCreateInput });
}

export function updateForm(id: string, data: SpecFormScalarData) {
  return prisma.specForm.update({ where: { id }, data: toFormWrite(data) });
}

/**
 * Remove ids from every entry's per-entry disable lists (#885).
 *
 * `EntrySpec.disabledGroupIds` and `disabledKeyIds` are `String[]` columns. **No
 * foreign key reaches inside a Postgres array**, so a cascade that removes a
 * group or a key leaves its id sitting in every entry that had turned it off —
 * ids the read returns and the write refuses, which would leave the panel
 * stripping ids it never added.
 *
 * One statement per column, not one per id: `&&` selects the rows that overlap
 * and the `unnest` rebuild drops every departing id at once. That is the bound
 * the task asked for — the work is proportional to the entries that actually
 * disabled something, and it is a single indexed pass rather than a loop.
 *
 * Runs inside the caller's transaction, always. "What happens if the prune fails
 * after the delete committed" has no answer worth writing; the answer is that it
 * cannot, because they commit together.
 */
async function pruneEntrySpecDisables(
  tx: Prisma.TransactionClient,
  { groupIds, keyIds }: { groupIds: readonly string[]; keyIds: readonly string[] },
): Promise<void> {
  if (groupIds.length > 0) {
    const ids = Prisma.join([...groupIds]);
    await tx.$executeRaw`
      UPDATE "entry_specs"
      SET "disabled_group_ids" = ARRAY(
        SELECT x FROM unnest("disabled_group_ids") AS x WHERE x NOT IN (${ids})
      )
      WHERE "disabled_group_ids" && ARRAY[${ids}]::text[]
    `;
  }
  if (keyIds.length > 0) {
    const ids = Prisma.join([...keyIds]);
    await tx.$executeRaw`
      UPDATE "entry_specs"
      SET "disabled_key_ids" = ARRAY(
        SELECT x FROM unnest("disabled_key_ids") AS x WHERE x NOT IN (${ids})
      )
      WHERE "disabled_key_ids" && ARRAY[${ids}]::text[]
    `;
  }
}

export function deleteForm(id: string, formKey: string) {
  // The ids are read BEFORE the delete: the cascade removes the rows this query
  // would have found, so reading after would prune nothing and look fine.
  return prisma.$transaction(async (tx) => {
    const groups = await tx.specGroup.findMany({
      where: { formId: id },
      select: { id: true, keys: { select: { id: true } } },
    });
    await pruneEntrySpecDisables(tx, {
      groupIds: groups.map((g) => g.id),
      keyIds: groups.flatMap((g) => g.keys.map((k) => k.id)),
    });
    await tx.specForm.delete({ where: { id } }); // cascades groups→keys→values; set-nulls terms/entrySpecs
    // F-360: a type naming the deleted sheet is left naming nothing, and its
    // whole config then cannot be saved ("unknown spec form") until somebody
    // finds the key. The sheet's own key is taken out of those configs.
    const clearedTypes = await tx.$queryRaw<{ id: string; key: string }[]>`
      UPDATE "content_types"
      SET "config" = "config" - 'specFormKey'
      WHERE jsonb_typeof("config") = 'object' AND "config" ->> 'specFormKey' = ${formKey}
      RETURNING "id", "key"
    `;
    return { clearedTypes };
  });
}

/**
 * Load a form with its groups (sortOrder asc) each with its keys (sortOrder asc).
 * `activeOnly` filters inactive groups/keys out (public reads); admin passes
 * false to see the whole tree for editing.
 */
export function findAssembledFormById(
  id: string,
  activeOnly = false,
): Promise<AssembledSpecForm | null> {
  return assembleForm({ id }, activeOnly);
}

export function findAssembledFormByKey(
  key: string,
  activeOnly = true,
): Promise<AssembledSpecForm | null> {
  return assembleForm({ key }, activeOnly);
}

function assembleForm(
  where: Prisma.SpecFormWhereUniqueInput,
  activeOnly: boolean,
): Promise<AssembledSpecForm | null> {
  const activeFilter = activeOnly ? { isActive: true } : {};
  return prisma.specForm.findUnique({
    where,
    include: {
      groups: {
        where: activeFilter,
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        include: {
          keys: {
            where: activeFilter,
            orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          },
        },
      },
    },
  });
}

// --- SpecGroup --------------------------------------------------------

export function findGroupById(id: string) {
  return prisma.specGroup.findUnique({ where: { id } });
}

/** Create a group appended at the end of its form (server-set sortOrder). */
export async function createGroup(formId: string, data: SpecGroupScalarData & { name: string }) {
  // One transaction, because the position is read from the siblings and then
  // written beside them — and because that is where `nextSortOrder` takes the
  // lock that makes two parallel creates produce two positions (#903).
  return prisma.$transaction(async (tx) => {
    const sortOrder = await nextSortOrder(tx, tx.specGroup, { formId });
    return tx.specGroup.create({
      data: { formId, sortOrder, ...toGroupWrite(data) } as Prisma.SpecGroupUncheckedCreateInput,
    });
  });
}

export function updateGroup(id: string, data: SpecGroupScalarData) {
  return prisma.specGroup.update({ where: { id }, data: toGroupWrite(data) });
}

export function deleteGroup(id: string) {
  return prisma.$transaction(async (tx) => {
    const keys = await tx.specKey.findMany({ where: { groupId: id }, select: { id: true } });
    // Both lists: a group id can be in `disabledGroupIds`, and its keys can be
    // in `disabledKeyIds` independently — an entry may have turned off one key
    // of a group somebody later deleted whole.
    await pruneEntrySpecDisables(tx, { groupIds: [id], keyIds: keys.map((k) => k.id) });
    return tx.specGroup.delete({ where: { id } }); // cascades its keys → values
  });
}

/** Persist a new order of a form's groups (sortOrder = index), atomically. */
export function reorderGroups(formId: string, orderedGroupIds: string[]) {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.specGroup.findMany({ where: { formId }, select: { id: true } });
    assertPermutation(
      siblings.map((row) => row.id),
      orderedGroupIds,
      "spec.all_ids_must_be_groups_of",
    );
    for (const [index, id] of orderedGroupIds.entries()) {
      await tx.specGroup.updateMany({ where: { id, formId }, data: { sortOrder: index } });
    }
  });
}

// --- SpecKey ----------------------------------------------------------

export function findKeyById(id: string) {
  return prisma.specKey.findUnique({ where: { id } });
}

/**
 * Create a key appended at the end of its group (server-set sortOrder).
 *
 * `formId` is passed rather than read back from the group because it is half of
 * the composite foreign key (#913): the database will refuse the row if it is
 * not the group's form, so the caller cannot get it wrong quietly.
 */
export async function createKey(
  groupId: string,
  formId: string,
  data: SpecKeyScalarData & { key: string; label: string; type: SpecKeyType },
) {
  // The group's keys are a scope of their own, so the POSITION lock is per
  // group: two keys going into two different groups of one form do not wait for
  // each other. Their machine keys still collide form-wide — that is the unique
  // index's job, and it does not need this lock to do it.
  return prisma.$transaction(async (tx) => {
    const sortOrder = await nextSortOrder(tx, tx.specKey, { groupId });
    return tx.specKey.create({
      data: {
        groupId,
        formId,
        sortOrder,
        ...toKeyWrite(data),
      } as Prisma.SpecKeyUncheckedCreateInput,
    });
  });
}

/**
 * How many stored values of this key hold `option` (#902).
 *
 * Both shapes in one predicate, because both are one column: a `SELECT` stores
 * the bare string and a `MULTISELECT` stores an array of them. A count that only
 * handled the scalar would report `0` for every multi-valued key and read as a
 * clean bill of health — the same shape of wrong answer as an unscoped count,
 * arrived at from the other direction.
 */
export async function countSpecValuesHoldingOption(
  specKeyId: string,
  option: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*)::bigint AS n
    FROM "spec_values" v
    WHERE v."spec_key_id" = ${specKeyId}
      AND (
        v."value" = to_jsonb(${option}::text)
        OR (jsonb_typeof(v."value") = 'array' AND v."value" @> jsonb_build_array(${option}::text))
      )
  `;
  return Number(rows[0]?.n ?? 0);
}

/**
 * How many stored items of this GROUP key answer the member at `path` (F-174).
 *
 * A group's value is a list of items, and a nested member lives under another
 * member's list, so the path names the keys from the outermost item down. The
 * jsonpath goes through every array it meets and skips what is not one, so a
 * value of another shape contributes nothing rather than erroring.
 */
export async function countSpecValuesHoldingItemMember(
  specKeyId: string,
  path: readonly string[],
): Promise<number> {
  const jsonPath = itemMemberJsonPath("$", path);
  const rows = await prisma.$queryRaw<{ n: bigint | null }[]>`
    SELECT COALESCE(SUM(jsonb_array_length(jsonb_path_query_array(v."value", ${jsonPath}::jsonpath))), 0)::bigint AS n
    FROM "spec_values" v
    WHERE v."spec_key_id" = ${specKeyId}
      AND jsonb_typeof(v."value") = 'array'
  `;
  return Number(rows[0]?.n ?? 0);
}

export function updateKey(id: string, data: SpecKeyScalarData) {
  return prisma.specKey.update({ where: { id }, data: toKeyWrite(data) });
}

export function deleteKey(id: string) {
  return prisma.$transaction(async (tx) => {
    await pruneEntrySpecDisables(tx, { groupIds: [], keyIds: [id] });
    return tx.specKey.delete({ where: { id } }); // cascades its SpecValues
  });
}

/** Persist a new order of a group's keys (sortOrder = index), atomically. */
export function reorderKeys(groupId: string, orderedKeyIds: string[]) {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.specKey.findMany({ where: { groupId }, select: { id: true } });
    assertPermutation(
      siblings.map((row) => row.id),
      orderedKeyIds,
      "spec.all_ids_must_be_keys_of",
    );
    for (const [index, id] of orderedKeyIds.entries()) {
      await tx.specKey.updateMany({ where: { id, groupId }, data: { sortOrder: index } });
    }
  });
}

// --- EntrySpec + SpecValue -------------------------------------------

export function findEntrySpec(entryId: string) {
  return prisma.entrySpec.findUnique({ where: { entryId } });
}

/** An entry's raw values (denormalized entryId → single indexed query). */
export function valuesForEntry(entryId: string) {
  return prisma.specValue.findMany({ where: { entryId } });
}

/** All values for many entries in ONE query (the compare/batch loader). */
export function valuesForEntries(entryIds: string[]) {
  if (entryIds.length === 0) return Promise.resolve([]);
  return prisma.specValue.findMany({ where: { entryId: { in: entryIds } } });
}

/** The EntrySpec rows (form snapshot + disable-lists) for many entries. */
export function entrySpecsForEntries(entryIds: string[]) {
  if (entryIds.length === 0) return Promise.resolve([]);
  return prisma.entrySpec.findMany({ where: { entryId: { in: entryIds } } });
}

export interface SpecValueInput {
  specKeyId: string;
  value: Prisma.InputJsonValue;
}

/**
 * Replace an entry's spec data atomically: upsert its `EntrySpec` (the resolved
 * form + disable-lists) and swap the `SpecValue` set of the current sheet's keys (delete + recreate). A
 * mid-write failure rolls back, leaving the previous values intact.
 */
export function replaceEntrySpecValues(params: {
  entryId: string;
  specFormId: string | null;
  disabledGroupIds: string[];
  disabledKeyIds: string[];
  /**
   * The keys of the sheet that applies NOW (F-179). Only the values of these are
   * swapped: the answer of a key that was retired, or that belongs to the sheet
   * the entry had before its category changed, is not part of this save and
   * waits where it is for the key or the category to come back.
   */
  currentKeyIds: string[];
  values: SpecValueInput[];
  /** The version the save is based on, null for a sheet never saved (#95). */
  expected?: Date | null;
}) {
  const { entryId, specFormId, disabledGroupIds, disabledKeyIds, currentKeyIds, values, expected } =
    params;
  return prisma.$transaction(async (tx) => {
    if (expected) {
      await claimed(
        tx.entrySpec.updateMany({
          where: { entryId, updatedAt: expected },
          data: { updatedAt: new Date() },
        }),
      );
    } else if (expected === null) {
      // Never saved: the insert is the claim, and a sheet somebody saved first is found.
      await claimed(
        tx.entrySpec.createMany({ data: [{ entryId, specFormId }], skipDuplicates: true }),
      );
    }
    await tx.entrySpec.upsert({
      where: { entryId },
      create: { entryId, specFormId, disabledGroupIds, disabledKeyIds },
      update: { specFormId, disabledGroupIds, disabledKeyIds },
    });
    await tx.specValue.deleteMany({ where: { entryId, specKeyId: { in: currentKeyIds } } });
    if (values.length > 0) {
      await tx.specValue.createMany({
        data: values.map((v) => ({ entryId, specKeyId: v.specKeyId, value: v.value })),
      });
    }
    return tx.entrySpec.findUnique({ where: { entryId } });
  });
}
