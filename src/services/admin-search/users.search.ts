import { prisma } from "../../database/prisma.js";
import { peopleOf } from "../user/person-reach.js";
import { defineAdminSearchProvider } from "./define.js";
import { listActiveProfileFields } from "../../repositories/user/profile-field.repository.js";
import { phoneSuffixMatches } from "../../repositories/user/user.repository.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { AdminSearchHit } from "./types.js";

/**
 * Users — matches email / first / last name, and a phone number by its last
 * four digits or more (M81 T81.19, the user list's own rule), excluding
 * soft-deleted accounts
 * (a scrubbed/erased user must never resurface via search). Gated by
 * `users:manage` so a lower-privilege admin can't probe for a customer's
 * existence.
 *
 * Profile fields declared `searchable` (M35 T34.5a) are matched too, by EXACT
 * value: `metadata @> {"key": "query"}` is what the `users_metadata_gin_idx`
 * GIN index serves, and a substring match over a JSONB value would scan every
 * row instead. That suits what these fields are for — a customer code, a
 * national ID, a referral token are looked up whole, not by fragment. Substring
 * search over them would need a trigram index per field, which is a bigger
 * decision than this task and belongs beside T35.3b's honest capability flags.
 */

/** `metadata @> { key: query }` for every field declared searchable. */
async function searchableProfileMatches(query: string): Promise<Prisma.UserWhereInput[]> {
  const definitions = await listActiveProfileFields();
  return definitions
    .filter((definition) => definition.isSearchable)
    .map((definition) => ({
      metadata: { path: [definition.key], equals: query },
    }));
}

export const usersSearchProvider = defineAdminSearchProvider({
  key: "users",
  order: 20,
  label: "Users",
  labelKey: "search.group.users",
  type: "user",
  capability: "users:manage",
  run: async (query, limit, { organizationId, opensAccounts }): Promise<AdminSearchHit[]> => {
    if (!opensAccounts) {
      const { rows } = await peopleOf(organizationId, { q: query, take: limit });
      return rows.map((person) => ({
        id: person.id,
        title:
          [person.firstName, person.lastName].filter(Boolean).join(" ") ||
          person.email ||
          person.phone ||
          person.id,
        subtitle: person.email ?? person.phone ?? "no identifier",
        type: "user",
        adminPath: `/people/people/${person.id}`,
      }));
    }
    const rows = await prisma.user.findMany({
      where: {
        deletedAt: null,
        OR: [
          { email: { contains: query, mode: "insensitive" } },
          { firstName: { contains: query, mode: "insensitive" } },
          { lastName: { contains: query, mode: "insensitive" } },
          // The id another system knows the person by (M81 T81.11), whole.
          { externalIdentities: { some: { subject: query } } },
          ...phoneSuffixMatches(query),
          ...(await searchableProfileMatches(query)),
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, email: true, phone: true, firstName: true, lastName: true, role: true },
    });
    return rows.map((r) => ({
      id: r.id,
      // Staff search: an account with no name is found by the identifier it has.
      title: [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email || r.phone || r.id,
      subtitle: `${r.email ?? r.phone ?? "no identifier"} · ${r.role.toLowerCase()}`,
      type: "user",
      adminPath: `/people/users/${r.id}`,
    }));
  },
});
