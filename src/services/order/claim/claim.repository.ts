import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";

/**
 * What a claim is read WITH (M40 T40.1a).
 *
 * One include, used by the transition runner, the customer's view and the
 * operator's queue alike — so a caller cannot accidentally act on a claim whose
 * items it did not load, which is how a finalisation guard comes to think every
 * item is decided.
 */
/**
 * A claim's items, in a TOTAL order.
 *
 * Tie-broken by id because every item of a claim is written in ONE nested
 * create, and `now()` is the TRANSACTION timestamp — so `createdAt` is
 * identical across them and Postgres is free to return them however it likes.
 * The same hazard the order include documents at its `lines`; this one missed
 * it, and the arbitrary order reached both a claim-detail read and an
 * intermittently failing suite (#809).
 *
 * Declared separately rather than inline so the `as const` below cannot make it
 * a readonly tuple, which Prisma's `orderBy` will not accept.
 */
const CLAIM_ITEM_ORDER: Prisma.ClaimItemOrderByWithRelationInput[] = [
  { createdAt: "asc" },
  { id: "asc" },
];

export const CLAIM_DETAIL_INCLUDE = {
  items: {
    include: { orderLine: true, inventoryItem: true },
    orderBy: CLAIM_ITEM_ORDER,
  },
  reason: true,
  order: { include: { lines: true } },
} as const;

// Typed through `satisfies` in a separate statement rather than inline, because
// an inline `satisfies Prisma.ClaimInclude` widens the literal and the payload
// type derived from it loses its relations — the include still works at run
// time, and the result is typed as a bare `Claim`.
const _typeCheck: Prisma.ClaimInclude = CLAIM_DETAIL_INCLUDE;
void _typeCheck;

/**
 * Whether another claim on this order already gave the delivery fee back
 * (#9: F-207): one resolved under a reason that refunds shipping, that gave
 * anything back at all. The fee comes back once per order, with the first.
 */
export async function shippingGivenBackByAnotherClaim(
  orderId: string,
  claimId: string,
): Promise<boolean> {
  const earlier = await prisma.claim.findFirst({
    where: {
      orderId,
      id: { not: claimId },
      reason: { refundsShipping: true },
      state: { category: "RESOLVED" },
      refundedMinor: { gt: 0 },
    },
    select: { id: true },
  });
  return earlier !== null;
}
