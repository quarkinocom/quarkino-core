import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

/**
 * ProfileFieldDefinition — what an instance asks its people (M35 T34.5a).
 *
 * Sibling of the content-field repository; only this layer touches Prisma for
 * profile fields. The one thing it does that its sibling does not is ask
 * `users.metadata` whether a definition is still answered, which is what stands
 * between a delete and a column of orphaned values.
 */

export interface ProfileFieldScalarData {
  key?: string;
  type?: string;
  label?: string;
  helpText?: string | null;
  placeholder?: string | null;
  config?: Prisma.InputJsonValue | null;
  isRequired?: boolean;
  involvedRoleIds?: string[];
  requiredRoleIds?: string[];
  surfaces?: string[];
  isUnique?: boolean;
  isSearchable?: boolean;
  groupKey?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

function toScalarWrite(data: ProfileFieldScalarData) {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.helpText !== undefined ? { helpText: data.helpText } : {}),
    ...(data.placeholder !== undefined ? { placeholder: data.placeholder } : {}),
    ...(data.config !== undefined
      ? { config: data.config === null ? Prisma.DbNull : data.config }
      : {}),
    ...(data.isRequired !== undefined ? { isRequired: data.isRequired } : {}),
    ...(data.involvedRoleIds !== undefined ? { involvedRoleIds: data.involvedRoleIds } : {}),
    ...(data.requiredRoleIds !== undefined ? { requiredRoleIds: data.requiredRoleIds } : {}),
    ...(data.surfaces !== undefined ? { surfaces: data.surfaces } : {}),
    ...(data.isUnique !== undefined ? { isUnique: data.isUnique } : {}),
    ...(data.isSearchable !== undefined ? { isSearchable: data.isSearchable } : {}),
    ...(data.groupKey !== undefined ? { groupKey: data.groupKey } : {}),
    ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

export async function listProfileFieldsPage(
  includeInactive: boolean,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    filter?: Prisma.ProfileFieldDefinitionWhereInput;
    orderBy?: Prisma.ProfileFieldDefinitionOrderByWithRelationInput[];
  },
) {
  const where: Prisma.ProfileFieldDefinitionWhereInput = {
    ...(includeInactive ? {} : { isActive: true }),
    ...(filter ?? {}),
  };
  const [rows, total] = await Promise.all([
    prisma.profileFieldDefinition.findMany({
      where,
      orderBy: orderBy?.length ? orderBy : [{ sortOrder: "asc" }, { key: "asc" }],
      skip,
      take,
    }),
    prisma.profileFieldDefinition.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Every definition that is unique, ACTIVE OR NOT (F-290). Deactivating a field
 * keeps its index, so the answers still collide in the database; the check for a
 * taken value has to look at the same set the index does.
 */
export async function listUniqueProfileFields() {
  return prisma.profileFieldDefinition.findMany({ where: { isUnique: true } });
}

/** Every ACTIVE definition, in the author's order. The value path reads this. */
export async function listActiveProfileFields() {
  return prisma.profileFieldDefinition.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
  });
}

export async function findProfileFieldById(id: string) {
  return prisma.profileFieldDefinition.findUnique({ where: { id } });
}

export async function findProfileFieldByKey(key: string) {
  return prisma.profileFieldDefinition.findUnique({ where: { key } });
}

export async function createProfileField(data: ProfileFieldScalarData & { key: string }) {
  return prisma.profileFieldDefinition.create({
    data: toScalarWrite(data) as Prisma.ProfileFieldDefinitionCreateInput,
  });
}

export async function updateProfileField(id: string, data: ProfileFieldScalarData) {
  return prisma.profileFieldDefinition.update({ where: { id }, data: toScalarWrite(data) });
}

export async function deleteProfileField(id: string) {
  return prisma.profileFieldDefinition.delete({ where: { id } });
}

/**
 * How many live accounts still answer this definition.
 *
 * Asked before a delete. `path` + `not: DbNull` is the JSONB key-existence test
 * the `users_metadata_gin_idx` GIN index serves — which is why that index uses
 * `jsonb_ops` rather than the narrower `jsonb_path_ops`.
 */
/**
 * Whoever already answers `key` with `value`, other than `exceptUserId`.
 *
 * The friendly half of `unique`: it turns a collision into a keyed 409 naming
 * the field instead of a raw constraint violation. It does NOT make the field
 * unique — two concurrent writes both read "free" here — which is why the
 * partial unique index in `unique-index.ts` exists and is the actual promise.
 */
export async function findUserHoldingProfileValue(
  key: string,
  value: string,
  exceptUserId?: string,
): Promise<{ id: string } | null> {
  return prisma.user.findFirst({
    where: {
      deletedAt: null,
      metadata: { path: [key], equals: value },
      ...(exceptUserId ? { id: { not: exceptUserId } } : {}),
    },
    select: { id: true },
  });
}

export async function countUsersHoldingProfileValue(key: string): Promise<number> {
  return (await countUsersHoldingProfileValues([key])).get(key) ?? 0;
}

/** The same count for a page of definitions, in one read of the accounts; none is absent. */
export async function countUsersHoldingProfileValues(keys: string[]): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  // `->>` is NULL for a missing key AND for a JSON null, which is how a cleared
  // answer is stored (F-292); a path filter counts the latter as an answer.
  const rows = await prisma.$queryRaw<{ key: string; n: number }[]>`
    SELECT k.key, count(*)::int AS n
      FROM users CROSS JOIN unnest(${keys}::text[]) AS k(key)
     WHERE deleted_at IS NULL AND metadata ->> k.key IS NOT NULL
     GROUP BY k.key`;
  return new Map(rows.map((row) => [row.key, row.n]));
}

/** Every field that names where it is asked, switched off or not: its key and those places. */
export function listPlacedProfileFields(): Promise<{ key: string; surfaces: string[] }[]> {
  return prisma.profileFieldDefinition.findMany({
    where: { surfaces: { isEmpty: false } },
    select: { key: true, surfaces: true },
  });
}
