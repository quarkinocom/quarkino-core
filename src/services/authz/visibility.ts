import { Prisma } from "../../generated/prisma/client.js";
import { hasCapability, type Capability, type CapabilitySet } from "./capabilities.js";

/**
 * Per-entry visibility (M33 T33.3b).
 *
 * `Entry.visibleToRoleIds` is empty on every row that has no restriction, which
 * is what every row meant before the column existed. A non-empty list means the
 * row is visible only to somebody holding one of those roles — everywhere,
 * which is the whole point. The issue puts it plainly: the forgotten channel is
 * the vulnerability.
 *
 * ## Why there is a raw-SQL form as well
 *
 * `whereFor` returns a Prisma fragment, and two of the read paths — the admin
 * FTS branch of `listEntries` and the public search — are raw SQL and cannot
 * take one. T33.3a shipped exactly that shape: `searchEntries` never reads the
 * `scope` fragment it is handed, so scope silently stops applying the moment a
 * caller types into the search box. That is latent today only because nothing
 * yet issues a scoped grant. Handing the raw paths `sqlFor` instead of leaving
 * them to be remembered is the fix for the class, not just the instance.
 *
 * ## The install tier sees everything, and that is not an escalation
 *
 * A restriction is a list of role ids with no foreign key behind it. Restrict a
 * row to a role, then delete the role or simply have nobody hold it, and the
 * row becomes unreachable by every human being: it still exists, still holds
 * its unique `(contentType, locale, slug)`, and no API can reach it. That is a
 * data-loss shape, not an access rule.
 *
 * `instance:manage` is exempt, for two reasons that both have to hold. The
 * lock-out floor from T33.1d guarantees at least one holder exists at all
 * times, so the exemption can never be vacuous. And it grants nothing new: a
 * holder of `instance:manage` can already assign themselves any role, so the
 * exemption removes a pointless step rather than a boundary. AC1 is untouched —
 * it speaks of a support admin, not of the install tier.
 *
 * ## Stale ids can restrict, never widen
 *
 * A deleted role's id is deliberately NOT removed from the rows, and this is
 * the one place the obvious tidy-up would be a security bug: a row restricted
 * to that role alone would end up with an EMPTY array, and empty means
 * unrestricted — so deleting a role would publish the content it was hiding.
 *
 * Leaving the id is safe by construction. Nobody holds it, so it matches
 * nobody, and the row simply stays hidden until the install tier repairs it.
 * The failure mode of this feature is therefore always "too little is visible",
 * never "too much".
 *
 * Deleting a role WITH reassignment is the exception, and it moves rather than
 * removes: `role-admin.service` rewrites the old id to the target role's, so
 * the operators who were just reassigned keep the entries they could see.
 */

/** Who is asking. The public is not an admin with an empty role list — it can never hold a role. */
export type Viewer =
  { kind: "public" } | { kind: "admin"; roleIds: readonly string[]; capabilities: CapabilitySet };

/** The public viewer, named so call sites read as a decision rather than an omission. */
export const PUBLIC_VIEWER: Viewer = { kind: "public" };

/**
 * The INSTANCE's own viewer — for reads that are not deciding what anybody may
 * see (#867).
 *
 * `viewer` is a required parameter now, on both entry resolvers, because an
 * optional one is one that gets left out: 37 of 38 call sites left it out while
 * it was optional. But a required parameter needs an honest answer for the
 * callers that genuinely have no operator behind them, and inventing a
 * "sees everything" flag per call site is how a narrowing quietly becomes a
 * suggestion.
 *
 * So there is one value, named once, and it is legitimate in exactly two
 * places:
 *
 * - a read whose row was ALREADY authorised upstream and which is fetching it
 *   again to serialise, mirror or count it;
 * - a worker or scheduler acting for the instance, where the restriction exists
 *   to hide the row from PEOPLE rather than from the system — the reasoning
 *   `systemAccessFor` already states for the organisation axis.
 *
 * It must never appear in `src/controllers/`. A request has an operator behind
 * it by definition, and a controller reaching for this is a controller deciding
 * that the caller sees everything. `_meta/narrowing-parameter.test.ts` asserts
 * that directly.
 *
 * It holds `instance:manage`, which `seesRestrictedEntries` reads as "sees
 * restricted rows" — the same construction as `systemAccessFor`, so the two
 * cannot drift apart.
 */
export const SYSTEM_VIEWER: Viewer = {
  kind: "admin",
  roleIds: [],
  capabilities: new Set<Capability>(["instance:manage"]),
};

/** The viewer for a verified admin identity (`request.adminUser`). */
export function viewerForAdmin(admin: {
  roleIds: readonly string[];
  capabilities: CapabilitySet;
}): Viewer {
  return { kind: "admin", roleIds: admin.roleIds, capabilities: admin.capabilities };
}

/** Does this viewer bypass restrictions entirely? See the install-tier note above. */
export function seesRestrictedEntries(viewer: Viewer): boolean {
  return viewer.kind === "admin" && hasCapability(viewer.capabilities, "instance:manage");
}

/**
 * The `where` fragment for a viewer.
 *
 * An unrestricted-only viewer contributes `visibleToRoleIds: { isEmpty: true }`
 * rather than nothing, so the restriction is enforced in the QUERY — the
 * pagination `total`, `skip`/`take` and every aggregate then operate on exactly
 * the set the viewer may see. Filtering after fetching passes a naive list test
 * and leaks through all three (#531, and T33.3a's `scopedWhere` for the same
 * reason).
 */
export function whereFor(viewer: Viewer): Prisma.EntryWhereInput {
  if (seesRestrictedEntries(viewer)) return {};
  if (viewer.kind === "public") {
    // M52 T52.8 — a template is an authoring artefact, never content, so it is
    // invisible to the public on the same terms a restricted row is. The
    // guarantee is `entries_template_never_published`, which no read can
    // bypass; this clause is the code-side half, so a read composing the
    // helper is covered whether or not it also filters on the status.
    //
    // PUBLIC only. An admin viewer must see templates — the back-office list
    // filters to them (AC 7), and hiding them here would make the feature
    // unreachable from the one surface it exists for.
    return { visibleToRoleIds: { isEmpty: true }, isTemplate: false };
  }
  if (viewer.roleIds.length === 0) {
    return { visibleToRoleIds: { isEmpty: true } };
  }
  return {
    OR: [
      { visibleToRoleIds: { isEmpty: true } },
      { visibleToRoleIds: { hasSome: [...viewer.roleIds] } },
    ],
  };
}

/**
 * The same rule as a SQL predicate, for the raw read paths.
 *
 * Returns `TRUE` for the install tier so callers can always `AND` it in
 * unconditionally — a caller that has to decide whether to include the clause
 * is a caller that can forget to.
 */
export function sqlFor(viewer: Viewer, column = Prisma.raw(`"visible_to_role_ids"`)): Prisma.Sql {
  if (seesRestrictedEntries(viewer)) return Prisma.sql`TRUE`;
  if (viewer.kind === "public" || viewer.roleIds.length === 0) {
    return Prisma.sql`${column} = '{}'`;
  }
  // `&&` is the array-overlap operator, which the GIN index serves.
  return Prisma.sql`(${column} = '{}' OR ${column} && ${[...viewer.roleIds]}::text[])`;
}

/**
 * May this viewer see THIS row?
 *
 * For the single-record paths, where the row is addressed by id and a `where`
 * fragment is not enough. A `false` is a 404 rather than a 403: a caller must
 * not learn that a record they may not see exists.
 */
export function mayViewRecord(viewer: Viewer, visibleToRoleIds: readonly string[]): boolean {
  if (visibleToRoleIds.length === 0) return true;
  if (seesRestrictedEntries(viewer)) return true;
  if (viewer.kind === "public") return false;
  return viewer.roleIds.some((roleId) => visibleToRoleIds.includes(roleId));
}
