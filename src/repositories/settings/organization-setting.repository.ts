import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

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
    select: { key: true, value: true },
  });
}

export function upsertOverride(
  organizationId: string,
  key: string,
  value: Prisma.InputJsonValue | null,
) {
  const data = { value: value === null ? Prisma.JsonNull : value };
  return prisma.organizationSetting.upsert({
    where: { organizationId_key: { organizationId, key } },
    create: { organizationId, key, ...data },
    update: data,
  });
}

/** Remove an override, returning whether there was one. */
export async function deleteOverride(organizationId: string, key: string): Promise<boolean> {
  const { count } = await prisma.organizationSetting.deleteMany({
    where: { organizationId, key },
  });
  return count > 0;
}
