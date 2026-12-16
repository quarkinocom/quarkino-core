import {
  findApplicablePriceLists,
  findDefaultCustomerGroup,
  findGroupsForUser,
} from "../../repositories/commerce/customer-group.repository.js";
import type { CustomerGroup } from "../../generated/prisma/client.js";
import type { PriceDisplayMode } from "../../generated/prisma/enums.js";

/**
 * Who the buyer is, commercially (M29 T29.10).
 *
 * One resolver, used by the catalog, the cart, checkout, tax and the invoice —
 * so a wholesale customer cannot see one price on the card and another at
 * checkout. Three properties it is built for:
 *
 *  - **Server-resolved, always.** A group is derived from the authenticated
 *    user id and nothing else. There is no header, no cookie and no body field
 *    that can assert one, so a customer can never ask for another group's
 *    prices (AC10).
 *  - **Exactly one effective group.** A buyer may belong to several segments;
 *    the strongest (`sortOrder` desc, then `key`) wins, deterministically.
 *  - **A guest is not a special case.** Guests — and users with no membership —
 *    resolve to the default group, so every path downstream has a group.
 */

/** The resolved commercial identity of a request. */
export interface ResolvedCustomerGroup {
  id: string | null;
  key: string;
  name: string;
  taxExempt: boolean;
  priceDisplayMode: PriceDisplayMode;
  /** True when this came from the default rather than a real membership. */
  isDefault: boolean;
}

/**
 * The fallback when an instance has configured no groups at all — which is
 * every instance until an admin creates one. Behaviour is then exactly what it
 * was before T29.10: no exemption, gross-first prices, no price list.
 */
export const NO_GROUP: ResolvedCustomerGroup = {
  id: null,
  key: "default",
  name: "Default",
  taxExempt: false,
  priceDisplayMode: "INCLUSIVE",
  isDefault: true,
};

function describe(group: CustomerGroup): ResolvedCustomerGroup {
  return {
    id: group.id,
    key: group.key,
    name: group.name,
    taxExempt: group.taxExempt,
    priceDisplayMode: group.priceDisplayMode,
    isDefault: group.isDefault,
  };
}

/**
 * The group a request belongs to. One query for a signed-in user (plus one for
 * the default when they have no membership), none beyond that — and the result
 * is meant to be resolved ONCE per request and threaded through (AC9).
 */
export async function resolveCustomerGroup(userId?: string | null): Promise<ResolvedCustomerGroup> {
  if (userId) {
    const memberships = await findGroupsForUser(userId);
    // Ordered strongest-first by the repository, so the first is the winner.
    const strongest = memberships[0]?.group;
    if (strongest) return describe(strongest);
  }
  const fallback = await findDefaultCustomerGroup();
  return fallback ? describe(fallback) : NO_GROUP;
}

/**
 * The price list that applies to (group, currency) right now, or null.
 *
 * Precedence: highest `priority` wins; a tie goes to the most recently created
 * list, and then to the lowest id — so two equally-configured lists always
 * resolve the same way rather than depending on query order. A list scoped to
 * no group competes on equal terms with a group-scoped one, which is what makes
 * an instance-wide seasonal sheet expressible.
 */
export async function resolvePriceListId(
  group: ResolvedCustomerGroup,
  currencyCode: string,
  at: Date = new Date(),
): Promise<string | null> {
  const lists = await findApplicablePriceLists(group.id, currencyCode, at);
  return lists[0]?.id ?? null;
}
