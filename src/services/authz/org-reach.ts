import type { OrgScope } from "./actions.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { ForbiddenError } from "../../utils/app-error.js";

/**
 * The two fields a tenancy narrowing needs, and nothing else (#850, #1052).
 *
 * `AdminAccess` is assignable to it, so a controller passes its whole access
 * and a signature taking this still says exactly what it reads. Most models
 * have only the organisation axis; `Entry` is the one with a per-record
 * visibility axis beside it, which is why that axis is not in here.
 *
 * ## Why it is its own module
 *
 * Repositories take it, and `admin-access.ts` — where `AdminAccess` lives —
 * imports `AdminIdentity` from the Fastify auth plugin. Declaring it there put
 * the plugin into every repository's type graph, and `tsconfig.seed.json` (the
 * legacy seed's, gone since M71 T71.12) compiled `prisma/**` without the
 * Fastify module augmentation: two errors appeared in `auth.plugin.ts` from a
 * change that never touched it. A type a repository takes must not drag a web
 * framework behind it.
 */
export interface OrgReach {
  organizationId: string;
  orgScope: OrgScope;
}

/**
 * Whether this reach speaks for the whole instance (#957, #1448): acting in
 * the root organisation, the instance's own team, or holding the route's
 * permission with `:all_orgs`.
 *
 * The question a row with no organisation asks before it is changed. A public
 * profile shows on every organisation's storefront and a content field
 * definition shapes every organisation's entries, so neither is a tenant's to
 * change, whatever capability the tenant's role grants. One function, so the
 * two rules cannot come to disagree about who the instance is.
 */
export function speaksForTheInstance(reach: OrgReach): boolean {
  return reach.orgScope === "all_orgs" || reach.organizationId === ROOT_ORGANIZATION_ID;
}

/**
 * Refuse a write to a row of the instance by a reach that does not speak for
 * it (#1448, #1449), with the key that says which kind of row it is.
 *
 * Asked before the row is read: such a row is no secret (its list is open to
 * every operator who may read it), and the answer is about the caller's
 * standing, so it is a 403 naming the rule rather than a 404.
 */
export function assertSpeaksForTheInstance(reach: OrgReach, messageKey: string): void {
  if (speaksForTheInstance(reach)) return;
  throw new ForbiddenError({ messageKey });
}
