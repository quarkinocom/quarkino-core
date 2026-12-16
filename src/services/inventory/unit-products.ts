import { prisma } from "../../database/prisma.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";

/** The product a unit is of, as a list names it. */
export interface UnitProduct {
  entryId: string;
  title: string;
}

/**
 * The product each translation group is, by group: the sister in the default
 * language, or the oldest there is. A unit names a group, which is no row of its
 * own, so nothing joins it.
 */
export async function productsOfGroups(
  groups: readonly string[],
  access: AdminAccess,
): Promise<ReadonlyMap<string, UnitProduct>> {
  const products = new Map<string, UnitProduct>();
  if (groups.length === 0) return products;
  const [entries, locale] = await Promise.all([
    prisma.entry.findMany({
      where: {
        translationGroupId: { in: [...new Set(groups)] },
        deletedAt: null,
        ...whereForOrg(access.orgScope, access.organizationId),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, title: true, locale: true, translationGroupId: true },
    }),
    getDefaultLocale(),
  ]);
  for (const entry of entries) {
    if (products.has(entry.translationGroupId) && entry.locale !== locale) continue;
    products.set(entry.translationGroupId, { entryId: entry.id, title: entry.title });
  }
  return products;
}
