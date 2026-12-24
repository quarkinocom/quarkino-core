import { prisma } from "../../database/prisma.js";
import { whereFor } from "../../services/authz/visibility.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { AdminAccess } from "../../services/authz/admin-access.js";

/**
 * The names behind ids, one statement a type (#222). What each type may tell
 * whom is decided here and nowhere else: `services/records/record-names.ts` is
 * the door.
 */

/**
 * Entries of the reader's organisation that their roles may see. A draft and an
 * entry in the trash are named: a list that points at one should say which.
 */
export async function entryTitles(ids: readonly string[], access: AdminAccess) {
  const rows = await prisma.entry.findMany({
    where: {
      id: { in: [...ids] },
      AND: [whereFor(access.viewer), whereForOrg(access.orgScope, access.organizationId)],
    },
    select: { id: true, title: true },
  });
  return rows.map((row) => ({ id: row.id, name: row.title }));
}

/** Terms are the instance's own: no organisation holds one. */
export function termNames(ids: readonly string[]) {
  return prisma.term.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
}

/** Content types, by their KEY: what every record that points at one stores. */
export async function contentTypeNames(keys: readonly string[]) {
  const rows = await prisma.contentType.findMany({
    where: { key: { in: [...keys] } },
    select: { key: true, name: true },
  });
  return rows.map((row) => ({ id: row.key, name: row.name }));
}

/** Price lists are the instance's own. */
export function priceListNames(ids: readonly string[]) {
  return prisma.priceList.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
}
