import { claimed } from "../../database/record-version.js";
import { prisma } from "../../database/prisma.js";
import { captureChange } from "../../services/history/capture.js";
import { stateSettingChanged } from "../../services/settings/setting-changed.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { SettingType } from "../../generated/prisma/enums.js";

/** Store SQL NULL for a cleared JSON value; otherwise the value as-is. */
function jsonOrNull(v: Prisma.InputJsonValue | null) {
  return v === null ? Prisma.DbNull : v;
}

/** Persistence for the dynamic settings registry. */

export interface SettingWriteData {
  group?: string;
  label?: string;
  type?: SettingType;
  value?: Prisma.InputJsonValue | null;
  config?: Prisma.InputJsonValue | null;
  isPublic?: boolean;
  sortOrder?: number;
}

const orderBy: Prisma.SettingOrderByWithRelationInput[] = [{ group: "asc" }, { sortOrder: "asc" }];

/**
 * The paginated admin settings list (#531). `excludeGroups` carries the gated
 * groups the caller may not see, so the exclusion happens in the query and not
 * after the read — otherwise `total` would count invisible rows.
 */
export async function listSettingsPage(
  { group, excludeGroups }: { group?: string | undefined; excludeGroups: string[] },
  {
    skip,
    take,
    filter,
    orderBy: sort,
  }: {
    skip: number;
    take: number;
    /** The list contract's sort (#544 T544.4). */
    filter?: Prisma.SettingWhereInput;
    orderBy?: Prisma.SettingOrderByWithRelationInput[];
  },
) {
  // AND, not two `group` keys: a caller who names a group they may not see must
  // get an empty page, never every OTHER group because the second key won.
  // The contract's own fragment goes INTO the `AND`, not beside it (#694). A
  // spread followed by `AND:` is the `listClaimQueue` shape: a contract that
  // sets `where.AND` for an ownership filter loses it to this one, silently,
  // and only for the caller who also named a group.
  const where: Prisma.SettingWhereInput = {
    AND: [
      filter ?? {},
      ...(group ? [{ group }] : []),
      ...(excludeGroups.length > 0 ? [{ group: { notIn: excludeGroups } }] : []),
    ],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.setting.findMany({ where, orderBy: sort ?? orderBy, skip, take }),
    prisma.setting.count({ where }),
  ]);
  return { rows, total };
}

/** Every setting by name, for a search over them: never a value. */
export function findSettingLabels(excludeGroups: readonly string[]) {
  return prisma.setting.findMany({
    where: { group: { notIn: [...excludeGroups] } },
    orderBy,
    select: { key: true, group: true, label: true },
  });
}

/**
 * The rows a tokenless caller may be served (#810).
 *
 * `allowedKeys` is REQUIRED rather than defaulted because the whole finding was
 * that `isPublic` alone decided this: the column is writable by any admin
 * holding `settings:manage`, so one PATCH moved a row — an auto-provisioned
 * instance secret, measured — across the boundary between private configuration
 * and the storefront's boot payload. A caller that wants the public view has to
 * name the set it considers public, and the only set in the codebase is
 * `publiclyReadableKeys()`. Calling this with a wider one is then an act with a
 * diff, which is what "however it was written" in the acceptance criterion asks
 * for.
 *
 * Both conditions hold at once, deliberately: the allowlist says a key MAY be
 * published and `isPublic` says the instance currently publishes it, and a key
 * dropped from the seed's public set must stop being served without a code
 * change.
 */
export function listPublicSettings(allowedKeys: readonly string[]) {
  return prisma.setting.findMany({
    where: { isPublic: true, key: { in: [...allowedKeys] } },
    orderBy,
  });
}

export function findSetting(key: string) {
  return prisma.setting.findUnique({ where: { key } });
}

/** Batched read for a known key set — one query instead of N (M29 T29.3). */
export function findSettingsByKeys(keys: string[]) {
  if (keys.length === 0) return Promise.resolve([]);
  return prisma.setting.findMany({ where: { key: { in: keys } } });
}

export type SettingRequired = SettingWriteData & {
  group: string;
  label: string;
  type: SettingType;
};

/** Optional fields common to create + update (required scalars are set explicitly). */
function toWrite(data: SettingWriteData) {
  return {
    ...(data.group !== undefined ? { group: data.group } : {}),
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.value !== undefined ? { value: jsonOrNull(data.value) } : {}),
    ...(data.config !== undefined ? { config: jsonOrNull(data.config) } : {}),
    ...(data.isPublic !== undefined ? { isPublic: data.isPublic } : {}),
    ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
  };
}

function toCreate(key: string, data: SettingRequired): Prisma.SettingCreateInput {
  return {
    key,
    group: data.group,
    label: data.label,
    type: data.type,
    ...(data.value !== undefined ? { value: jsonOrNull(data.value) } : {}),
    ...(data.config !== undefined ? { config: jsonOrNull(data.config) } : {}),
    ...(data.isPublic !== undefined ? { isPublic: data.isPublic } : {}),
    ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
  };
}

/**
 * The three writes below capture a change record (M37 T37.1b).
 *
 * The history is written in the SAME transaction as the change, so a rolled
 * back write leaves no row claiming it happened. That matters more here than
 * almost anywhere else: a setting changed quietly is the classic cause of an
 * outage nobody can explain, and the audit log records only THAT a setting was
 * updated — never to what.
 */
export function createSetting(key: string, data: SettingRequired) {
  return prisma.$transaction(async (tx) => {
    const after = await tx.setting.create({ data: toCreate(key, data) });
    await captureChange(tx, "setting", { before: null, after });
    await stateSettingChanged(tx, key);
    return after;
  });
}

/**
 * `operation` is `RESTORE` when the write puts back a recorded value: the
 * history shows it as one, never as an ordinary edit.
 */
export function updateSetting(
  key: string,
  data: SettingWriteData,
  operation: "UPDATE" | "RESTORE" = "UPDATE",
  /** The version the change is based on; a row that has moved since is not written (#95). */
  expected?: Date,
) {
  return prisma.$transaction(async (tx) => {
    // Read inside the transaction, so the "before" is the row this write
    // actually replaced rather than whatever it looked like a moment earlier.
    const before = await tx.setting.findUnique({ where: { key } });
    if (expected) {
      await claimed(
        tx.setting.updateMany({
          where: { key, updatedAt: expected },
          data: { updatedAt: new Date() },
        }),
      );
    }
    const after = await tx.setting.update({ where: { key }, data: toWrite(data) });
    await captureChange(tx, "setting", { before, after, operation });
    await stateSettingChanged(tx, key);
    return after;
  });
}

/** One value of {@link writeSettingValues}: the row to create when none exists yet. */
export interface SettingValueWrite {
  key: string;
  value: Prisma.InputJsonValue;
  create: SettingRequired;
}

/**
 * Several settings' values in ONE transaction, each change captured (D-012 D):
 * the instance's languages and its default are held to each other, so they
 * change together or not at all. A row that is absent (an instance that never
 * stored the key and answered with its declared value) is created from its
 * specification; a row that already holds the value is left as it is, so an
 * unchanged key writes no history.
 */
export function writeSettingValues(writes: readonly SettingValueWrite[]) {
  return prisma.$transaction(async (tx) => {
    const changed: string[] = [];
    for (const { key, value, create } of writes) {
      const before = await tx.setting.findUnique({ where: { key } });
      if (!before) {
        const after = await tx.setting.create({ data: toCreate(key, { ...create, value }) });
        await captureChange(tx, "setting", { before: null, after });
        await stateSettingChanged(tx, key);
        changed.push(key);
        continue;
      }
      if (JSON.stringify(before.value) === JSON.stringify(value)) continue;
      const after = await tx.setting.update({ where: { key }, data: { value } });
      await captureChange(tx, "setting", { before, after, operation: "UPDATE" });
      await stateSettingChanged(tx, key);
      changed.push(key);
    }
    return changed;
  });
}

export function deleteSetting(key: string) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.setting.findUnique({ where: { key } });
    // Read before the delete: the group is the row's.
    await stateSettingChanged(tx, key);
    const deleted = await tx.setting.delete({ where: { key } });
    await captureChange(tx, "setting", { before, after: null });
    return deleted;
  });
}

/** Idempotent seed helper: create the setting if absent, leave admin edits alone. */
export function upsertSetting(key: string, create: SettingRequired) {
  return prisma.setting.upsert({ where: { key }, update: {}, create: toCreate(key, create) });
}
