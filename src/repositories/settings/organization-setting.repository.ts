import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { claimed, StaleRecordError } from "../../database/record-version.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { stateSettingChanged } from "../../services/settings/setting-changed.js";

/**
 * The organisation settings overlay (#153, M34).
 *
 * One row per (organisation, key) that a tenant has answered differently. The
 * absence of a row is the ordinary case and means "use the instance's".
 */

export function findOverride(organizationId: string, key: string) {
  return prisma.organizationSetting.findUnique({
    where: { organizationId_key: { organizationId, key } },
  });
}

/** Every override this organisation holds, for the keys asked about. */
export function findOverrides(organizationId: string, keys?: readonly string[]) {
  return prisma.organizationSetting.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      ...(keys ? { key: { in: [...keys] } } : {}),
    },
    select: { key: true, value: true, updatedAt: true },
  });
}

/**
 * Every organisation's overrides of these keys, in one read: for a sweep over
 * every organisation, which resolves each one's answer without a read per
 * organisation (`resolveSettingValuesOfEveryOrganization`).
 */
export function findOverridesOfEveryOrganization(keys: readonly string[]) {
  return prisma.organizationSetting.findMany({
    where: { key: { in: [...keys] } },
    select: { organizationId: true, key: true, value: true },
    orderBy: [{ organizationId: "asc" }, { key: "asc" }],
  });
}

export function upsertOverride(
  organizationId: string,
  key: string,
  value: Prisma.InputJsonValue | null,
) {
  const data = { value: value === null ? Prisma.JsonNull : value };
  return prisma.$transaction(async (tx) => {
    const written = await tx.organizationSetting.upsert({
      where: { organizationId_key: { organizationId, key } },
      create: { organizationId, key, ...data },
      update: data,
    });
    await stateSettingChanged(tx, key, organizationId);
    return written;
  });
}

/**
 * An override written only over what the operator saw (#95): the override of that
 * version, or, where they saw the instance's own answer, no override at all.
 */
export async function writeOverrideAt(
  organizationId: string,
  key: string,
  value: Prisma.InputJsonValue | null,
  expected: Date,
  instanceVersion: Date,
) {
  const data = { value: value === null ? Prisma.JsonNull : value };
  const id = { organizationId_key: { organizationId, key } };
  const scope = whereForOrg("own_org", organizationId);
  if (
    await prisma.organizationSetting.findFirst({ where: { ...scope, key }, select: { key: true } })
  ) {
    return prisma.$transaction(async (tx) => {
      await claimed(
        tx.organizationSetting.updateMany({
          where: { ...scope, key, updatedAt: expected },
          data,
        }),
      );
      await stateSettingChanged(tx, key, organizationId);
      return tx.organizationSetting.findUniqueOrThrow({ where: id });
    });
  }
  if (instanceVersion.getTime() !== expected.getTime()) throw new StaleRecordError();
  try {
    return await prisma.$transaction(async (tx) => {
      const made = await tx.organizationSetting.create({ data: { organizationId, key, ...data } });
      await stateSettingChanged(tx, key, organizationId);
      return made;
    });
  } catch (error) {
    // Somebody answered it first, between the read above and this.
    if (isUniqueViolation(error)) throw new StaleRecordError();
    throw error;
  }
}

/** Remove an override, returning whether there was one. */
export async function deleteOverride(organizationId: string, key: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.organizationSetting.deleteMany({ where: { organizationId, key } });
    // The organisation reads the instance's value again: its answer changed.
    if (count > 0) await stateSettingChanged(tx, key, organizationId);
    return count > 0;
  });
}
