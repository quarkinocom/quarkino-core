import { prisma } from "../../database/prisma.js";
import { readProduct } from "../cart/cart-lines.js";
import { buildPriceContext, resolvePricesFor } from "../catalog/price.service.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { lineKindFor } from "../catalog/product-kind.js";
import {
  liveVariantsForEntries,
  variantPriceKey,
  variantPricedEntries,
} from "../catalog/variant-read.js";
import { whereForOrg } from "../authz/scope.js";
import { ValidationError } from "../../utils/app-error.js";
import { phoneSearchDigits } from "../../utils/phone.js";
import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { peopleOf } from "../user/person-reach.js";

/**
 * The operator's lookup surface (M39 T39.1d).
 *
 * The unglamorous half that decides whether the desk is usable at all: an
 * operator on the phone needs to find a piece by reference, a customer by phone
 * or email, and that customer's saved addresses, in a keystroke or two. An
 * order desk you cannot search from is a demo.
 *
 * It is also, in the customer half, the quiet way a customer database walks out
 * of a building. Three controls, and none of them is optional:
 *
 *  - a MINIMUM QUERY LENGTH, so the search cannot be asked for "everything";
 *  - a THIN SUMMARY — the declared fields and nothing else, asserted against
 *    the response schema, so a field added to `User` later cannot leak by
 *    simply existing;
 *  - an AUDIT ROW per customer search, recording who looked up whom.
 *
 * Rate limiting is declared on the routes, where Fastify can see it.
 */

/**
 * Below this, a search is a table scan with extra steps. Two characters is
 * enough to be a reference prefix and short enough not to be an export.
 */
export const MIN_LOOKUP_QUERY_LENGTH = 2;

/** How many rows a lookup will ever return, however the caller asks. */
export const LOOKUP_PAGE_SIZE = 20;

function assertQueryLongEnough(query: string): string {
  const trimmed = query.trim();
  if (trimmed.length < MIN_LOOKUP_QUERY_LENGTH) {
    throw new ValidationError(
      { q: "order_desk.query_too_short" },
      { messageKey: "order_desk.query_too_short", params: { min: MIN_LOOKUP_QUERY_LENGTH } },
    );
  }
  return trimmed;
}

export interface PieceLookupHit {
  productEntryId: string;
  title: string;
  reference: string | null;
  /** What it costs today, through the same resolver the storefront prices by. */
  unitPriceCents: number | null;
  currency: string;
  kind: string;
  availability: string | null;
  /** Whether the desk may put this on a draft at all. */
  sellable: boolean;
  /**
   * The variants on sale of a product sold in several (#1350). The desk adds
   * one by its `productUnitId`, and is refused the product without one. Absent
   * for a product that has none.
   */
  variants?: {
    productUnitId: string;
    code: string | null;
    options: Record<string, unknown>;
    availability: string;
    unitPriceCents: number | null;
  }[];
  /** The publication state, so an operator knows what they are selling. */
  status: string;
  /** Set when somebody is already holding it. */
  heldUntil: string | null;
  heldBy: "cart" | "order" | null;
}

/**
 * Finds pieces by reference or title.
 *
 * A piece that cannot be sold — sold, soft-deleted — is returned MARKED rather
 * than hidden (AC2). Hiding it answers the operator's question ("where is
 * REF-114?") with silence, which sends them to look somewhere else; marking it
 * answers it. What it can never be is silently addable.
 *
 * An unpublished entry is a different matter: it is returned only to an
 * operator holding `order_desk.unpublished.create` (D39.3), and to everyone
 * else it does not exist.
 */
export async function lookupPieces(
  query: string,
  opts: { includeUnpublished: boolean; organizationId: string },
): Promise<PieceLookupHit[]> {
  const q = assertQueryLongEnough(query);

  const rows = await prisma.entry.findMany({
    where: {
      // The acting organisation's catalogue, not the instance's (M33 T33.5b).
      // A desk is a shop's desk, and selling another tenant's piece is not a
      // mistake anybody would notice until the wrong parcel left.
      ...whereForOrg("own_org", opts.organizationId),
      contentType: { key: PRODUCT_TYPE_KEY },
      deletedAt: null,
      ...(opts.includeUnpublished ? {} : { status: "PUBLISHED" }),
      OR: [
        { title: { contains: q, mode: "insensitive" } },
        { slug: { contains: q, mode: "insensitive" } },
        // The reference lives in the entry's authored `data`, so the match is a
        // JSON path rather than a column.
        { data: { path: ["reference"], string_contains: q } },
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: LOOKUP_PAGE_SIZE,
    select: { id: true, title: true, slug: true, status: true, deletedAt: true, data: true },
  });
  if (rows.length === 0) return [];

  const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: null });
  // The page's variants in one query, and every price in one pass: a product's
  // own beside each of its variants', which has its own where one was authored.
  const variants = await liveVariantsForEntries(rows.map((row) => row.id));
  const prices = await resolvePricesFor(
    rows.flatMap((row) => {
      const entry = { id: row.id, data: (row.data ?? {}) as Record<string, unknown> };
      return [entry, ...variantPricedEntries(entry, variants.get(row.id) ?? [], PRODUCT_TYPE_KEY)];
    }),
    priceCtx,
  );

  // One query for every hold on the whole result set, rather than one per row.
  const holds = await prisma.reservation.findMany({
    where: { productEntryId: { in: rows.map((row) => row.id) }, status: "ACTIVE" },
    select: { productEntryId: true, expiresAt: true, orderId: true },
  });
  const holdBy = new Map(holds.map((hold) => [hold.productEntryId, hold]));

  return rows.map((row) => {
    const { availability, kind } = readProduct(row);
    const data = (row.data ?? {}) as { reference?: unknown };
    const hold = holdBy.get(row.id);
    // A kind whose module is off lists as holding nothing; adding it is refused.
    const stockBearing = lineKindFor(kind)?.holdsStock ?? false;
    return {
      productEntryId: row.id,
      title: row.title,
      reference: typeof data.reference === "string" ? data.reference : null,
      unitPriceCents: prices.get(row.id)?.amountMinor ?? null,
      currency: priceCtx.currency.code,
      kind,
      availability: stockBearing ? availability : null,
      // A piece that is merely HELD is still sellable at the desk — the whole
      // point of T39.4c is converting somebody's hold into an order.
      sellable: prices.has(row.id) && (!stockBearing || availability !== "sold"),
      status: row.status,
      ...(variants.has(row.id)
        ? {
            variants: variants.get(row.id)!.map((variant) => ({
              productUnitId: variant.id,
              code: variant.code,
              options: variant.optionValues,
              availability: variant.availability,
              unitPriceCents: prices.get(variantPriceKey(row.id, variant.id))?.amountMinor ?? null,
            })),
          }
        : {}),
      heldUntil: hold?.expiresAt.toISOString() ?? null,
      heldBy: hold ? (hold.orderId ? "order" : "cart") : null,
    };
  });
}

export interface CustomerLookupHit {
  userId: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  orderCount: number;
  lastOrderAt: string | null;
}

/**
 * Finds customers by email, name or phone, and returns a SUMMARY.
 *
 * Deliberately not a profile: no address, no locale, no status detail, no
 * marketing consent, nothing an operator does not need to pick the right
 * person out of two. The declared shape is the whole disclosure decision, and
 * the response schema is what holds it to that.
 */
export async function lookupCustomers(
  query: string,
  reach: OrgReach,
): Promise<CustomerLookupHit[]> {
  const q = assertQueryLongEnough(query);

  // An operator of one organisation finds its own people, by the contact details
  // its own records hold.
  const rows = speaksForTheInstance(reach)
    ? await prisma.user.findMany({
        where: {
          deletedAt: null,
          OR: [
            { email: { contains: q, mode: "insensitive" } },
            { firstName: { contains: q, mode: "insensitive" } },
            { lastName: { contains: q, mode: "insensitive" } },
            { phone: { contains: q, mode: "insensitive" } },
            ...phoneSearchDigits(q).map((digits) => ({ phone: { contains: digits } })),
          ],
        },
        orderBy: { createdAt: "desc" },
        take: LOOKUP_PAGE_SIZE,
        select: { id: true, email: true, firstName: true, lastName: true, phone: true },
      })
    : (
        await peopleOf(reach.organizationId, {
          q,
          sort: "-lastRelationAt",
          take: LOOKUP_PAGE_SIZE,
        })
      ).rows;
  if (rows.length === 0) return [];

  // "How many orders, and when was the last" in two grouped queries rather than
  // two per row — the shape that keeps a twenty-hit search O(1) in queries.
  const ids = rows.map((row) => row.id);
  const stats = await prisma.order.groupBy({
    by: ["userId"],
    // "How many orders with US" — an order this organisation never took is not
    // part of the answer, and counting it would tell an operator about a
    // relationship another tenant has.
    where: { userId: { in: ids }, ...whereForOrg("own_org", reach.organizationId) },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  const byUser = new Map(stats.map((stat) => [stat.userId, stat]));

  return rows.map((row) => ({
    userId: row.id,
    email: row.email,
    firstName: row.firstName,
    lastName: row.lastName,
    phone: row.phone,
    orderCount: byUser.get(row.id)?._count._all ?? 0,
    lastOrderAt: byUser.get(row.id)?._max.createdAt?.toISOString() ?? null,
  }));
}

export interface CustomerAddress {
  id: string;
  label: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  address1: string;
  address2: string | null;
  city: string;
  province: string | null;
  zip: string;
  countryCode: string;
  phone: string | null;
  secondPhone: string | null;
  latitude: number | null;
  longitude: number | null;
  divisionId: string | null;
  isDefault: boolean;
}

/**
 * One customer's saved addresses, scoped to that customer.
 *
 * Returns an empty list for a customer who has none and for one who does not
 * exist — the two are indistinguishable on purpose, so the endpoint is not a
 * way to ask whether an account exists.
 *
 * The book is the person's own. An operator of one organisation is offered the
 * addresses on that organisation's orders for them instead.
 */
export async function listCustomerAddresses(
  userId: string,
  reach: OrgReach,
): Promise<CustomerAddress[]> {
  if (!speaksForTheInstance(reach)) return addressesOnOrders(userId, reach.organizationId);
  const rows = await prisma.address.findMany({
    where: { userId, user: { deletedAt: null } },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
    take: LOOKUP_PAGE_SIZE,
  });
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    firstName: row.firstName,
    lastName: row.lastName,
    company: row.company,
    address1: row.address1,
    address2: row.address2,
    city: row.city,
    province: row.province,
    zip: row.zip,
    countryCode: row.countryCode,
    phone: row.phone,
    secondPhone: row.secondPhone,
    latitude: row.latitude,
    longitude: row.longitude,
    divisionId: row.divisionId,
    isDefault: row.isDefault,
  }));
}

/** The different addresses this person's orders here went to, newest first; `id` is the order's. */
async function addressesOnOrders(
  userId: string,
  organizationId: string,
): Promise<CustomerAddress[]> {
  const orders = await prisma.order.findMany({
    where: { userId, ...whereForOrg("own_org", organizationId) },
    orderBy: { createdAt: "desc" },
    take: LOOKUP_PAGE_SIZE,
    select: { id: true, shipTo: true },
  });
  const seen = new Set<string>();
  return orders.flatMap(({ id, shipTo }) => {
    const to = shipTo as Partial<CustomerAddress> | null;
    if (!to?.address1 || !to.city || !to.zip || !to.countryCode) return [];
    const address = {
      firstName: to.firstName ?? null,
      lastName: to.lastName ?? null,
      company: to.company ?? null,
      address1: to.address1,
      address2: to.address2 ?? null,
      city: to.city,
      province: to.province ?? null,
      zip: to.zip,
      countryCode: to.countryCode,
      phone: to.phone ?? null,
      secondPhone: to.secondPhone ?? null,
      latitude: to.latitude ?? null,
      longitude: to.longitude ?? null,
      divisionId: to.divisionId ?? null,
    };
    const key = JSON.stringify(address);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ id, label: null, ...address, isDefault: false }];
  });
}
