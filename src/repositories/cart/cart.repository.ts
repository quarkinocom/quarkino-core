import { prisma } from "../../database/prisma.js";
import { ensureImplicitUnit } from "../catalog/product-unit.repository.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { appendOrderEvent } from "../order/order.repository.js";
import { hashOpaqueToken } from "../../utils/crypto.js";
import { captureChanges } from "../../services/history/capture.js";

const cartInclude = {
  // Tie-broken by id: a cart MERGE writes several lines in one transaction, and
  // `now()` is the transaction timestamp, so `createdAt` alone leaves their
  // order to Postgres (#809).
  lines: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  // Application ORDER is part of the answer once a cart may hold several codes
  // (M29 T29.12), so it is sorted here rather than left to row order.
  coupons: { orderBy: [{ appliedAt: "asc" }, { couponId: "asc" }] },
  // Which gift packaging the basket chose, if one was chosen by key.
  giftPackagingChoice: { select: { optionId: true } },
} satisfies Prisma.CartInclude;

type LoadedCart = Prisma.CartGetPayload<{ include: typeof cartInclude }>;

/** One stored line of a basket. */
export type CartLineRow = LoadedCart["lines"][number];

/**
 * A cart with its lines and codes. The packaging choice is optional: every
 * load here includes it, but a cart loaded elsewhere with only its lines and
 * codes is still a cart, and a reader that needs the choice reads it then.
 *
 * 🔴 `lines` is the BASKET: the lines saved for later are never in it. They are
 * split off here, where the cart is loaded, so every reader of `lines` (the
 * money, the holds, the coupons, checkout, the order desk) leaves them out by
 * construction rather than by remembering to. `savedLines` is the rest, for
 * the cart's answer and the line routes; a cart built elsewhere may carry none.
 */
export type CartWithLines = Omit<LoadedCart, "giftPackagingChoice"> & {
  giftPackagingChoice?: LoadedCart["giftPackagingChoice"];
  savedLines?: CartLineRow[];
};

/** The basket and the saved lines, apart. */
function splitSaved(cart: LoadedCart): CartWithLines {
  return {
    ...cart,
    lines: cart.lines.filter((line) => !line.saved),
    savedLines: cart.lines.filter((line) => line.saved),
  };
}

function splitSavedOrNull(cart: LoadedCart | null): CartWithLines | null {
  return cart ? splitSaved(cart) : null;
}

/**
 * A guest cart by its cookie token, in ONE organisation (#1106).
 *
 * The token is the credential for the cart, and the organisation is the
 * storefront asking. A token minted on one shop's storefront is not a cart on
 * another's, so a mismatch reads as no cart at all.
 */
export async function findCartByToken(
  token: string,
  organizationId: string,
): Promise<CartWithLines | null> {
  return splitSavedOrNull(
    await prisma.cart.findFirst({
      where: { token, ...whereForOrg("own_org", organizationId) },
      include: cartInclude,
    }),
  );
}

export interface ProductEntryRow {
  id: string;
  title: string;
  slug: string;
  status: string;
  deletedAt: Date | null;
  data: unknown;
}

/** Loads the catalog entries backing a set of cart lines (price/availability/status). */
export function findProductEntriesByIds(ids: string[]): Promise<ProductEntryRow[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.entry.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true, slug: true, status: true, deletedAt: true, data: true },
  });
}

/**
 * The same rows, only those belonging to ONE organisation — for a product id
 * that arrives in a request rather than from a row the system wrote (#1115).
 *
 * The order desk resolved the ids an operator typed through the unscoped read
 * above, whose exemption is about a CART: "the cart's organisation is what
 * bounds which products could get in there, applied where the line is added".
 * The desk is a second place lines are added, and it applied nothing — an
 * operator in A put B's unique piece on A's draft and B's unit went to
 * `reserved`. `own_org` in the ORDER's organisation, not the operator's reach:
 * an operator who reaches every organisation still sells one organisation's
 * stock on that organisation's order.
 */
export function findProductEntriesByIdsInOrganization(
  ids: string[],
  organizationId: string,
): Promise<ProductEntryRow[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.entry.findMany({
    where: { id: { in: ids }, ...whereForOrg("own_org", organizationId) },
    select: { id: true, title: true, slug: true, status: true, deletedAt: true, data: true },
  });
}

/**
 * Outgoing reference edges for a set of products (used to resolve each line's
 * collection/brand membership for coupon SCOPE rules). A product's edges point
 * at its brand and collection entries alike.
 */
export function findOutgoingReferences(
  fromIds: string[],
): Promise<{ fromEntryId: string; toEntryId: string }[]> {
  if (fromIds.length === 0) return Promise.resolve([]);
  return prisma.entryReference.findMany({
    where: { fromEntryId: { in: fromIds } },
    select: { fromEntryId: true, toEntryId: true },
  });
}

/** A person's cart in ONE organisation: one each, per `(userId, organizationId)` (#1106). */
export async function findCartByUserId(
  userId: string,
  organizationId: string,
): Promise<CartWithLines | null> {
  return splitSavedOrNull(
    await prisma.cart.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: cartInclude,
    }),
  );
}

export async function findCartById(id: string): Promise<CartWithLines | null> {
  return splitSavedOrNull(await prisma.cart.findUnique({ where: { id }, include: cartInclude }));
}

/** Where the search for the cart's next wallet hold key starts, if a checkout noted it. */
export async function findCartWalletHoldKey(cartId: string): Promise<string | null> {
  const cart = await prisma.cart.findUnique({
    where: { id: cartId },
    select: { walletHoldKey: true },
  });
  return cart?.walletHoldKey ?? null;
}

/** Notes it. By SQL, so that `updated_at` stays the shopper's: this is no change to the basket. */
export async function noteCartWalletHoldKey(cartId: string, key: string): Promise<void> {
  await prisma.$executeRaw`UPDATE "carts" SET "wallet_hold_key" = ${key} WHERE "id" = ${cartId}`;
}

/**
 * A new guest cart in the storefront's organisation (#1106).
 *
 * The organisation is the caller's to name, and there is no default: until
 * #1106 all three writers here stamped `ROOT_ORGANIZATION_ID`, because a public
 * request had no organisation to give them. `resolveCartForRequest` passes
 * root when the request sent no storefront key, which is today's behaviour.
 */
export async function createGuestCart(
  token: string,
  organizationId: string,
): Promise<CartWithLines> {
  return splitSaved(
    await prisma.cart.create({ data: { token, organizationId }, include: cartInclude }),
  );
}

/**
 * The person's cart in the storefront's organisation, made here unless another
 * request has made it since the caller looked: then that one.
 */
export async function createUserCart(
  userId: string,
  organizationId: string,
): Promise<CartWithLines> {
  return splitSaved(await makeUserCart(prisma, userId, organizationId));
}

/**
 * One `INSERT ... ON CONFLICT DO NOTHING`, then a read. A person's first two
 * requests may both find no cart, and the second insert must neither fail nor,
 * inside the merge, abort the transaction it is in: so not a caught violation,
 * and not Prisma's `upsert`, which with an `include` reads and then inserts.
 */
async function makeUserCart(
  client: Prisma.TransactionClient,
  userId: string,
  organizationId: string,
): Promise<LoadedCart> {
  await client.cart.createMany({ data: [{ userId, organizationId }], skipDuplicates: true });
  return client.cart.findUniqueOrThrow({
    where: { userId_organizationId: { userId, organizationId } },
    include: cartInclude,
  });
}

/**
 * Adds a line. A cart holds one line per unit (`cart_lines_one_line_per_unit`),
 * so a second add of the same unit throws Prisma `P2002` — the service maps
 * that to a 409.
 *
 * The line records WHICH UNIT is in the basket (M38 T38.1d): the variant the
 * caller names (M79 T79.5), or the product's own unit, minted if this is the
 * first thing that has needed it. It is recorded beside the product rather
 * than instead of it.
 */
export function addCartLine(
  cartId: string,
  productEntryId: string,
  unitPriceCents: number,
  /** The variant the line is for (M79 T79.5); left out, the product's own unit. */
  productUnitId?: string,
  /** How many (#246); checked by the service against the unit before it gets here. */
  quantity = 1,
) {
  return prisma.$transaction(async (tx) => {
    const unitId = productUnitId ?? (await ensureImplicitUnit(productEntryId, tx)).id;
    return tx.cartLine.create({
      data: { cartId, productEntryId, productUnitId: unitId, unitPriceCents, quantity },
    });
  });
}

/**
 * Moves a saved line back into the basket, at the price and quantity the
 * service has just checked, in place of creating one: the unit already has its
 * row, and the one-line-per-unit rule would refuse a second.
 */
export async function restoreSavedCartLine(
  cartId: string,
  lineId: string,
  unitPriceCents: number,
  quantity: number,
): Promise<boolean> {
  const { count } = await prisma.cartLine.updateMany({
    where: { id: lineId, cartId, saved: true },
    data: { saved: false, unitPriceCents, quantity },
  });
  return count > 0;
}

/** Sets a basket line aside for later. Returns whether a row changed. */
export async function saveCartLineForLater(cartId: string, lineId: string): Promise<boolean> {
  const { count } = await prisma.cartLine.updateMany({
    where: { id: lineId, cartId, saved: false },
    data: { saved: true },
  });
  return count > 0;
}

/**
 * Sets one line's quantity, scoped to the cart (#246). Returns whether a row
 * changed, so a line that went between the read and the write is a 404 and not
 * a silent no-op.
 */
export async function setCartLineQuantity(
  cartId: string,
  lineId: string,
  quantity: number,
): Promise<boolean> {
  const { count } = await prisma.cartLine.updateMany({
    where: { id: lineId, cartId },
    data: { quantity },
  });
  return count > 0;
}

/**
 * Removes a product from a cart, scoped to the cart: the line for one unit of
 * it where one is named, and otherwise every line of the product. A product
 * without variants has one line either way. Returns how many rows went.
 */
export async function removeCartLine(
  cartId: string,
  productEntryId: string,
  productUnitId?: string | null,
): Promise<number> {
  const { count } = await prisma.cartLine.deleteMany({
    where: { cartId, productEntryId, ...(productUnitId ? { productUnitId } : {}) },
  });
  return count;
}

/** Removes one line by its id, scoped to the cart. */
export async function removeCartLineById(cartId: string, lineId: string): Promise<number> {
  const { count } = await prisma.cartLine.deleteMany({ where: { id: lineId, cartId } });
  return count;
}

/**
 * Re-snapshots a line's price. The cart re-resolves prices on every read
 * (T29.12), so the stored number follows the live one — otherwise the "prices
 * changed" notice would fire again on the very next read.
 */
export async function updateCartLinePrice(
  cartId: string,
  productEntryId: string,
  unitPriceMinor: number,
  productUnitId?: string | null,
): Promise<void> {
  // The basket's lines: a saved one is not re-priced until it comes back.
  await prisma.cartLine.updateMany({
    where: { cartId, saved: false, productEntryId, ...(productUnitId ? { productUnitId } : {}) },
    data: { unitPriceCents: unitPriceMinor },
  });
}

export interface UpdateCartFlagsInput {
  giftPackaging?: boolean;
  note?: string | null;
}

/** Sets cart-level attributes (gift flag / note). */
export async function updateCartFlags(
  cartId: string,
  input: UpdateCartFlagsInput,
): Promise<CartWithLines> {
  return splitSaved(
    await prisma.cart.update({
      where: { id: cartId },
      data: {
        ...(input.giftPackaging !== undefined ? { giftPackaging: input.giftPackaging } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      },
      include: cartInclude,
    }),
  );
}

// --- coupons ---------------------------------------------------------------

/** Attaches a code. The `(cartId, couponId)` unique makes a re-apply a P2002. */
export function addCartCoupon(
  cartId: string,
  couponId: string,
  /**
   * The rulebook version in force at this instant (M55 T55.4b AC1). Recorded
   * here rather than looked up at evaluation time, because "in force" is a fact
   * about WHEN the code was applied and there is no way to recover it later.
   */
  rulebookVersionId: string | null = null,
): Promise<{ id: string }> {
  return prisma.cartCoupon.create({
    data: { cartId, couponId, rulebookVersionId },
    select: { id: true },
  });
}

/** Detaches one code, or (with no id) every code on the cart. */
export async function removeCartCoupons(cartId: string, couponId?: string): Promise<number> {
  const { count } = await prisma.cartCoupon.deleteMany({
    where: { cartId, ...(couponId ? { couponId } : {}) },
  });
  return count;
}

/**
 * Takes what an order bought out of the basket it was placed from (F-130): its
 * lines, and the codes it used. What was put in since stays, with its gift
 * wish; an emptied basket starts afresh.
 */
export async function takeOrderOutOfCart(
  cartId: string,
  order: {
    id: string;
    lines: { productEntryId: string | null; productUnitId: string | null }[];
  },
  tx: Prisma.TransactionClient,
): Promise<void> {
  const bought = order.lines.flatMap((line) =>
    line.productEntryId
      ? [
          {
            productEntryId: line.productEntryId,
            ...(line.productUnitId
              ? { OR: [{ productUnitId: line.productUnitId }, { productUnitId: null }] }
              : {}),
          },
        ]
      : [],
  );
  // The basket's lines only: what was saved for later was not bought, and stays.
  if (bought.length > 0) {
    await tx.cartLine.deleteMany({ where: { cartId, saved: false, OR: bought } });
  }
  await tx.cartCoupon.deleteMany({
    where: { cartId, coupon: { redemptions: { some: { orderId: order.id } } } },
  });
  // The packaging choice goes with the flag, or the next basket would be
  // wrapped in the last one's box. A basket holding only saved lines is empty.
  await tx.cartGiftPackaging.deleteMany({
    where: { cartId, cart: { lines: { none: { saved: false } } } },
  });
  await tx.cart.updateMany({
    where: { id: cartId, lines: { none: { saved: false } } },
    data: { giftPackaging: false, note: null },
  });
}

/**
 * Merges a guest cart (by token) into a user's cart, transactionally: the user
 * cart is created if absent, guest lines are moved in **deduped by unit**
 * (a piece already in the user cart is dropped; another size of the same product
 * is another line, F-129), the guest's
 * gift/note/coupon fill any the user cart hasn't set, and the guest cart is
 * deleted (its remaining lines cascade away). Idempotent when there's no guest
 * cart. Returns the resulting user cart.
 *
 * The guest's unpaid orders from that basket come along (#277): those in one
 * of `claimStateKeys` (the workflow's PENDING states), unpaid or part paid,
 * that the guest's own cart token proves are theirs, never an email match.
 * Each is given the account and moved to the account's basket, so its next
 * checkout finds it and supersedes it under #275's rules. Before this the
 * order stayed the deleted basket's and nobody's, holding its pieces against
 * its own buyer. A paid order is not claimed: it is not a basket's to replace.
 *
 * The token also says who placed the order, which an email match cannot, so it
 * makes the person the organisation's customer (`Order.customerActedAt`, #222):
 * for the orders claimed here, and for a paid one that is this account's by
 * now. Never for one that is nobody's yet: the address on it may be somebody
 * else's, whose next sign-in would join it to them already marked.
 */
export function mergeGuestIntoUser(
  guestToken: string,
  userId: string,
  organizationId: string,
  claimStateKeys: readonly string[] = [],
): Promise<CartWithLines> {
  return prisma.$transaction(async (tx) => {
    // The guest cart's row first: a page that sends several requests at once
    // after a sign-in merges it once, and the others wait here, then find it gone
    // and answer the cart it went into.
    await tx.$queryRaw`SELECT "id" FROM "carts" WHERE "token" = ${guestToken} FOR UPDATE`;
    let userCart = await tx.cart.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: cartInclude,
    });
    userCart ??= await makeUserCart(tx, userId, organizationId);

    // Only a guest cart from the SAME storefront merges (#1106). Another shop's
    // basket is not this person's basket here, and its lines are not products
    // this storefront sells.
    const guest = await tx.cart.findFirst({
      where: { token: guestToken, ...whereForOrg("own_org", organizationId) },
      include: cartInclude,
    });
    if (!guest) return splitSaved(userCart);

    // A line from before lines named a unit stands for the whole product.
    const sameThing = (
      a: { productEntryId: string; productUnitId: string | null },
      b: { productEntryId: string; productUnitId: string | null },
    ) =>
      a.productEntryId === b.productEntryId &&
      (a.productUnitId === null || b.productUnitId === null || a.productUnitId === b.productUnitId);
    // Both carts' lines, saved ones included (these are the raw loads): a unit
    // the account saved for later stays saved, and a guest's saved line comes
    // across saved.
    for (const line of guest.lines) {
      if (!userCart.lines.some((own) => sameThing(own, line))) {
        await tx.cartLine.create({
          data: {
            cartId: userCart.id,
            productEntryId: line.productEntryId,
            // The guest line already resolved a unit; carry it rather than
            // resolving again, so a merge cannot land on a different one.
            productUnitId: line.productUnitId,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            saved: line.saved,
          },
        });
      }
    }

    const carry: UpdateCartFlagsInput = {};
    if (guest.giftPackaging && !userCart.giftPackaging) carry.giftPackaging = true;
    if (guest.note && !userCart.note) carry.note = guest.note;
    if (Object.keys(carry).length > 0) {
      await tx.cart.update({ where: { id: userCart.id }, data: carry });
    }
    // The guest's chosen packaging comes with the flag it chose it under; an
    // account that already wanted packaging keeps its own choice.
    const guestChoice = guest.giftPackagingChoice?.[0];
    if (carry.giftPackaging && guestChoice) {
      await tx.cartGiftPackaging.create({
        data: { cartId: userCart.id, scope: "cart", optionId: guestChoice.optionId },
      });
    }

    // Codes the guest had come along, keeping their application order and
    // skipping any the user cart already carries. The per-cart LIMIT is not
    // enforced here — it is a read-time rule, and a merge that silently threw
    // away a code the customer had typed would be worse than a cart that
    // reports one code too many on its next read.
    const held = new Set(userCart.coupons.map((row) => row.couponId));
    for (const row of guest.coupons) {
      if (held.has(row.couponId)) continue;
      await tx.cartCoupon.create({
        data: {
          cartId: userCart.id,
          couponId: row.couponId,
          appliedAt: row.appliedAt,
          // The rules it was entered under (F-132): fixed when the code was
          // typed, and signing in is not typing it again.
          rulebookVersionId: row.rulebookVersionId,
        },
      });
      held.add(row.couponId);
    }

    // Carry the guest's live holds onto the user cart before the guest cart is
    // deleted (otherwise the FK's SET NULL would orphan them).
    await tx.reservation.updateMany({
      where: { cartId: guest.id, status: "ACTIVE" },
      data: { cartId: userCart.id },
    });

    // The guest's unpaid orders of this basket, proved by its token (#277).
    // Same storefront: the guest cart itself was matched by organisation.
    const claimed = await tx.order.findMany({
      where: {
        cartId: guest.id,
        organizationId,
        userId: null,
        guestTokenHash: hashOpaqueToken(guestToken),
        paymentStatus: { in: ["PENDING", "PARTIALLY_PAID"] },
        stateKey: { in: [...claimStateKeys] },
      },
    });
    if (claimed.length > 0) {
      // Recorded as a change of the order: who took a guest's order, and when,
      // is a question somebody will ask.
      const changes = [];
      for (const before of claimed) {
        const after = await tx.order.update({
          where: { id: before.id },
          data: {
            userId,
            cartId: userCart.id,
            customerActedAt: before.customerActedAt ?? new Date(),
          },
        });
        changes.push({ before, after });
      }
      await captureChanges(tx, "order", changes);
      for (const order of claimed) {
        await appendOrderEvent(
          order.id,
          {
            type: "claimed_by_account",
            messageKey: "order.event.claimed_by_account",
            metadata: { userId },
          },
          tx,
        );
      }
    }

    await tx.order.updateMany({
      where: {
        cartId: guest.id,
        organizationId,
        userId,
        guestTokenHash: hashOpaqueToken(guestToken),
        customerActedAt: null,
      },
      data: { customerActedAt: new Date() },
    });

    await tx.cart.delete({ where: { id: guest.id } });

    return splitSaved(
      await tx.cart.findUniqueOrThrow({ where: { id: userCart.id }, include: cartInclude }),
    );
  });
}
