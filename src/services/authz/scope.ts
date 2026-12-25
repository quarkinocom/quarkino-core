import { Prisma } from "../../generated/prisma/client.js";
import {
  grantCovers,
  parseGrant,
  ALL_ORGS_SUFFIX,
  type ParsedGrant,
  type Scope,
  type OrgScope,
} from "./actions.js";

// Re-exported so `scope.ts` stays the address every caller already knows. The
// definitions moved to `actions.ts` for #551: `catalog.ts` must parse a grant
// before matching it, and importing scope.ts there would close a cycle —
// scope.ts already reads DEVELOPER_ONLY_KEYS from catalog.ts.
export { parseGrant, ALL_ORGS_SUFFIX, type ParsedGrant, type Scope, type OrgScope };
import { isCoreCapability } from "./capabilities.js";
import { DEVELOPER_ONLY_KEYS } from "./catalog.js";
import { expandAlias } from "./legacy-aliases.js";

/**
 * The widest ORGANISATION reach this grant set gives for the permission.
 *
 * Widest wins, as with {@link scopeFor}: holding both the plain grant and its
 * `:all_orgs` form means `all_orgs`. Never by wildcard for a developer-tier
 * resource, for the same reason record scope is not.
 *
 * A route that asks for a capability by name (`content:manage`) has no single
 * permission to name here: it reaches as far as every permission the capability
 * stands for does.
 */
export function orgScopeFor(grants: Iterable<string>, wanted: string): OrgScope {
  if (isCoreCapability(wanted)) {
    const held = [...grants];
    const reaches = (permission: string) => orgScopeFor(held, permission) === "all_orgs";
    return expandAlias(wanted).every(reaches) ? "all_orgs" : "own_org";
  }
  const resource = wanted.slice(0, wanted.lastIndexOf("."));
  const isDeveloperTier = DEVELOPER_ONLY_KEYS.has(resource);
  for (const raw of grants) {
    const { permission, orgScope } = parseGrant(raw);
    if (orgScope !== "all_orgs") continue;
    if (!grantCovers(permission, wanted)) continue;
    if (isDeveloperTier && permission.includes("*")) continue;
    return "all_orgs";
  }
  return "own_org";
}

/**
 * The `where` fragment narrowing a query to one organisation.
 *
 * `all_orgs` contributes nothing, so a cross-organisation caller's query is
 * byte-identical to what it was before organisations existed — the same
 * property `whereForScope` has for record ownership.
 */
export function whereForOrg(
  orgScope: OrgScope,
  organizationId: string,
): { organizationId?: string } {
  return orgScope === "all_orgs" ? {} : { organizationId };
}

/** The same narrowing as {@link whereForOrg}, for the raw-SQL read paths. */
export function sqlForOrg(
  orgScope: OrgScope,
  organizationId: string,
  column: Prisma.Sql = Prisma.raw('"organization_id"'),
): Prisma.Sql {
  if (orgScope === "all_orgs") return Prisma.sql`TRUE`;
  return Prisma.sql`${column} = ${organizationId}`;
}

/**
 * The widest scope this grant set gives for the permission, or null when it
 * gives none.
 *
 * Widest wins: holding both `edit:own` and `edit` means `all`. A narrower grant
 * can never take away what a broader one gave, which is how additive role
 * unions have to behave — otherwise adding a role could remove access.
 */
export function scopeFor(grants: Iterable<string>, wanted: string): Scope | null {
  const resource = wanted.slice(0, wanted.lastIndexOf("."));
  const isDeveloperTier = DEVELOPER_ONLY_KEYS.has(resource);
  let best: Scope | null = null;
  for (const raw of grants) {
    const { permission, scope } = parseGrant(raw);
    if (!grantCovers(permission, wanted)) continue;
    if (isDeveloperTier && permission.includes("*")) continue; // never by wildcard
    if (scope === "all") return "all";
    best = best ?? "own";
  }
  return best;
}

/**
 * The `where` fragment for a scope, over the column that names the owner.
 *
 * `all` contributes nothing, so an unscoped caller's query is byte-identical to
 * what it was before this existed.
 */
export function whereForScope(
  scope: Scope,
  ownerField: string,
  actorId: string,
): Prisma.EntryWhereInput {
  if (scope === "all") return {};
  // Equality, not `in` with null: a null owner belongs to nobody.
  return { [ownerField]: actorId };
}

/**
 * The same narrowing as {@link whereForScope}, as a SQL predicate.
 *
 * The FTS branch of the admin entry list is raw SQL and cannot take a Prisma
 * fragment. Before this existed it was handed one and silently dropped it, so a
 * scoped caller who typed anything into the search box saw everybody's rows —
 * latent only because nothing yet issues a scoped grant. Returns TRUE for an
 * unscoped caller so it can be ANDed in unconditionally (M33 T33.3b).
 */
export function sqlForScope(scope: Scope, ownerColumn: Prisma.Sql, actorId: string): Prisma.Sql {
  if (scope === "all") return Prisma.sql`TRUE`;
  // Equality, not `IN`: a null owner belongs to nobody, and NULL = x is never true.
  return Prisma.sql`${ownerColumn} = ${actorId}`;
}

/**
 * Both forms of one scope, so a caller cannot supply the fragment and forget
 * the predicate. Every read path takes this pair rather than either half.
 */
export interface ScopedQuery {
  allowed: boolean;
  where: Prisma.EntryWhereInput;
  sql: Prisma.Sql;
  scope: Scope | null;
  /** How far this query reaches across organisations (M33 T33.5b). */
  orgScope: OrgScope;
}

/** {@link scopedWhere}, in both forms. `ownerColumn` is the raw SQL column name. */
export function scopedQuery(
  grants: Iterable<string>,
  wanted: string,
  ownerField: string,
  ownerColumn: Prisma.Sql,
  actorId: string,
  /**
   * The acting organisation (T33.4b). Omitted only by a caller that has none —
   * a worker acting as the system — and such a caller reads every organisation
   * by construction, so it must say so rather than be given a silent default.
   */
  organizationId?: string,
): ScopedQuery {
  const scope = scopeFor(grants, wanted);
  const orgScope = organizationId === undefined ? "all_orgs" : orgScopeFor(grants, wanted);
  if (scope === null) {
    return { allowed: false, where: {}, sql: Prisma.sql`FALSE`, scope: null, orgScope };
  }
  // BOTH narrowings, ANDed. A caller takes the pair and cannot apply one and
  // forget the other — which is the whole reason `ScopedQuery` exists rather
  // than two loose helpers.
  const org = organizationId === undefined ? {} : whereForOrg(orgScope, organizationId);
  return {
    allowed: true,
    where: { ...whereForScope(scope, ownerField, actorId), ...org },
    sql: Prisma.sql`${sqlForScope(scope, ownerColumn, actorId)} AND ${
      organizationId === undefined ? Prisma.sql`TRUE` : sqlForOrg(orgScope, organizationId)
    }`,
    scope,
    orgScope,
  };
}

/** Everything a caller needs to scope one query, in one call. */
export function scopedWhere(
  grants: Iterable<string>,
  wanted: string,
  ownerField: string,
  actorId: string,
): { allowed: boolean; where: Prisma.EntryWhereInput; scope: Scope | null } {
  const scope = scopeFor(grants, wanted);
  if (scope === null) return { allowed: false, where: {}, scope: null };
  return { allowed: true, where: whereForScope(scope, ownerField, actorId), scope };
}

/**
 * May this actor act on THIS record?
 *
 * Used on the single-record paths, where a `where` fragment is not enough
 * because the row is addressed by id. The caller decides what a `false` means:
 * for a read it is a 404 (an `:own` holder must not learn that somebody else's
 * record exists), for a write a 403.
 */
export function mayActOnRecord(
  scope: Scope | null,
  ownerId: string | null,
  actorId: string,
): boolean {
  if (scope === null) return false;
  if (scope === "all") return true;
  return ownerId !== null && ownerId === actorId;
}
