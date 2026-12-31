import { prisma } from "../../database/prisma.js";
import { whereFor, type Viewer } from "../../services/authz/visibility.js";
import { whereForOrg } from "../../services/authz/scope.js";

/** One page a shop has one of, with the fields its type declares. */
export interface SingletonFields {
  entryId: string;
  type: { id: string; name: string };
  fields: { id: string; key: string; label: string; config: unknown }[];
}

/**
 * The fields of the organisation's single pages (its site's facts, its footer),
 * each on the one entry an operator would open: the first of `locales` it is
 * written in. A page nobody has made yet has no fields to open.
 */
export async function findSingletonFields(
  organizationId: string,
  viewer: Viewer,
  locales: readonly string[],
): Promise<SingletonFields[]> {
  const types = await prisma.contentType.findMany({
    where: { kind: "SINGLETON", isActive: true },
    orderBy: { key: "asc" },
    select: {
      id: true,
      name: true,
      fields: {
        where: { field: { isActive: true } },
        orderBy: { sortOrder: "asc" },
        select: {
          labelOverride: true,
          field: { select: { id: true, key: true, label: true, config: true } },
        },
      },
      entries: {
        where: {
          AND: [
            { deletedAt: null, locale: { in: [...locales] } },
            whereFor(viewer),
            whereForOrg("own_org", organizationId),
          ],
        },
        select: { id: true, locale: true },
      },
    },
  });
  return types.flatMap(({ id, name, fields, entries }) => {
    const entry = [...entries].sort(
      (a, b) => locales.indexOf(a.locale) - locales.indexOf(b.locale),
    )[0];
    if (!entry) return [];
    return [
      {
        entryId: entry.id,
        type: { id, name },
        fields: fields.map(({ labelOverride, field }) => ({
          ...field,
          label: labelOverride ?? field.label,
        })),
      },
    ];
  });
}
