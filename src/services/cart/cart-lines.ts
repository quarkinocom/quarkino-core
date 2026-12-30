import {
  findProductEntriesByIds,
  type CartWithLines,
  type ProductEntryRow,
} from "../../repositories/cart/cart.repository.js";
import { findUnitsForLines } from "../../repositories/catalog/product-unit.repository.js";
import { resolvePricesFor } from "../catalog/price.service.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { lineKindFor, resolveProductKind, type ProductKind } from "../catalog/product-kind.js";
import type { LineKind } from "../../modules/commerce/public/line-kinds.js";
import type { CartRemovedReason } from "../../models/cart/cart.schemas.js";
import type { PriceContext } from "../catalog/price-resolver.js";
import {
  resolveSaleWindow,
  saleWindowToday,
  saleWindowsForEntries,
} from "../inventory/sale-window.js";

export interface ResolvedCartLine {
  productId: string;
  title: string;
  slug: string;
  /** The live price of ONE, in the cart currency's minor units. */
  unitPriceMinor: number;
  /**
   * What the whole line costs: `unitPriceMinor × quantity` (#246). The one
   * number every sum over a basket reads, so the cart page, the coupons and
   * checkout cannot come to charge a line of three as one.
   */
  lineTotalMinor: number;
  /** The struck-through "was" price, when a list price or campaign cut it. */
  compareAtMinor: number | null;
  onSale: boolean;
  availability: string;
  /**
   * What the piece IS (M29 T29.15). `PHYSICAL` for everything authored before
   * that task, which is what those pieces already were. It decides whether the
   * line needs shipping, whether it holds a reservation, and which
   * place-of-supply rule taxes it.
   */
  kind: ProductKind;
  /**
   * The kind `kind` names, resolved once when the line is (M76 T76.5): what
   * checkout, reservation and shipping ask, rather than looking the name up
   * again. A line whose kind no enabled module answers to never gets this far.
   */
  lineKind: LineKind;
  /**
   * Which UNIT is in the basket (M38 T38.1d). Carried so checkout can stamp it
   * onto the order line without a second query.
   */
  productUnitId: string | null;
  /**
   * The line's own key (M79 T79.5): the unit for a variant's line, the product
   * for any other. A cart may hold two sizes of one product, so the product id
   * no longer names a line on its own; a product without variants is keyed as
   * it always was.
   */
  lineKey: string;
  /** Which variant the line is for; absent on a line of a product without variants. */
  variant?: { productUnitId: string; optionValues: Record<string, unknown> };
  quantity: number;
  /**
   * The most one order may take of the line's unit, null where the shop set no
   * cap. Absent from a line that is not a stored cart's.
   */
  maxPerOrder?: number | null;
}

/** A line to drop from the stored cart: the product, and its unit for a variant's line. */
export interface StaleLine {
  productEntryId: string;
  productUnitId: string | null;
}

export interface CartRemovedNotice {
  productEntryId: string;
  /** The variant the removed line was for, where it was one (M79 T79.5). */
  productUnitId?: string;
  /**
   * `out_of_season` is M55 T55.8's addition (AC6): the piece is still published
   * and still listed, and simply cannot be bought today. It is a separate word
   * from `sold` because it is a separate thing to tell a customer — one is gone
   * and the other is back in June.
   */
  reason: CartRemovedReason;
}

/**
 * A line whose price is not what it was when the piece was added — because a
 * campaign started, a campaign ended, or the buyer signed in and their group's
 * price list took over (M29 T29.10 AC2). Reported so the storefront can say
 * "prices changed" rather than quietly charging a different number.
 */
export interface CartPriceChange {
  productEntryId: string;
  /** The variant whose line was repriced, where it was one. */
  productUnitId?: string;
  fromMinor: number;
  toMinor: number;
}

/**
 * Pulls the availability a cart cares about out of a product's jsonb data.
 * The PRICE is deliberately not read here any more: since M29 T29.9 it comes
 * from `resolvePrice`, so an authored per-currency price is honoured and a raw
 * `price_cents` is never the last word.
 */
export function readProduct(row: ProductEntryRow): {
  availability: string | null;
  kind: ProductKind;
} {
  const d = (row.data ?? {}) as Record<string, unknown>;
  return {
    availability: typeof d.availability === "string" ? d.availability : null,
    kind: resolveProductKind(d),
  };
}

/**
 * Resolves a cart's stored lines against the current catalog. Lines whose
 * product was sold or removed/unpublished are reported in `removed` and their
 * ids collected in `staleLines` (the caller prunes them); `reserved` pieces are
 * kept. Shared by the cart view and the coupon context builder so the two never
 * disagree.
 *
 * Since T29.12 the price is **re-resolved on every read** through the caller's
 * one-per-request {@link PriceContext}, not read back from the add-time
 * snapshot. That is what lets a campaign that started an hour ago, or the price
 * list a buyer gained by signing in, actually reach the cart — the same number
 * the product card shows, because it comes from the same resolver.
 */
export async function resolveActiveLines(
  cart: CartWithLines,
  priceCtx: PriceContext,
): Promise<{
  lines: ResolvedCartLine[];
  removed: CartRemovedNotice[];
  staleLines: StaleLine[];
  repriced: CartPriceChange[];
}> {
  const rows = await findProductEntriesByIds(cart.lines.map((l) => l.productEntryId));
  const byId = new Map(rows.map((r) => [r.id, r]));
  // One query for the whole basket (M55 T55.8). A window is a property of the
  // product, so it is resolved for the page rather than per line.
  const today = await saleWindowToday();
  const windows = await saleWindowsForEntries(
    rows.map((row) => row.id),
    today,
  );

  // The unit each line names. A variant's line is its own thing to price, to
  // hold and to find sold: the product's price and availability are the best of
  // its sizes, and say nothing about this one.
  const units = await findUnitsForLines(
    cart.lines.map((l) => l.productUnitId).filter((id): id is string => id !== null),
  );
  const variantOf = (line: { productUnitId: string | null }) => {
    const unit = line.productUnitId ? units.get(line.productUnitId) : undefined;
    return unit && !unit.isImplicit ? unit : null;
  };
  const keyOf = (line: { productEntryId: string; productUnitId: string | null }) =>
    variantOf(line)?.id ?? line.productEntryId;

  const prices = await resolvePricesFor(
    cart.lines.flatMap((line) => {
      const row = byId.get(line.productEntryId);
      if (!row) return [];
      const variant = variantOf(line);
      return [
        {
          id: row.id,
          data: (row.data ?? {}) as Record<string, unknown>,
          typeKey: PRODUCT_TYPE_KEY,
          ...(variant ? { productUnitId: variant.id, key: variant.id } : {}),
        },
      ];
    }),
    priceCtx,
  );

  const lines: ResolvedCartLine[] = [];
  const removed: CartRemovedNotice[] = [];
  const staleLines: StaleLine[] = [];
  const drop = (
    line: { productEntryId: string; productUnitId: string | null },
    reason: CartRemovedReason,
  ) => {
    const variant = variantOf(line);
    removed.push({
      productEntryId: line.productEntryId,
      ...(variant ? { productUnitId: variant.id } : {}),
      reason,
    });
    // By unit only for a variant's line: a product without variants is one
    // line, and is dropped as it always was.
    staleLines.push({ productEntryId: line.productEntryId, productUnitId: variant?.id ?? null });
  };
  const repriced: CartPriceChange[] = [];

  for (const line of cart.lines) {
    const row = byId.get(line.productEntryId);
    if (!row || row.deletedAt || row.status !== "PUBLISHED") {
      drop(line, "removed");
      continue;
    }
    const { availability, kind } = readProduct(row);
    // A kind whose module is off (M76 T76.5 AC3): the piece cannot be sold here
    // now, which is what `removed` tells a customer about an unpublished one.
    const lineKind = lineKindFor(kind);
    if (!lineKind) {
      drop(line, "removed");
      continue;
    }
    // Only stock-holding kinds can be sold out from under a basket. A file has
    // no single copy to lose, so a stray `availability` on a digital entry must
    // never empty someone's cart (AC7).
    const variant = variantOf(line);
    // A retired variant is no longer offered (D79.5). Checkout refuses a cart
    // that still holds one before it gets here; a cart read drops the line.
    if (variant?.retiredAt) {
      drop(line, "removed");
      continue;
    }
    if ((variant?.availability ?? availability) === "sold" && lineKind.holdsStock) {
      drop(line, "sold");
      continue;
    }
    // A season that closed while the basket sat open (M55 T55.8 AC6). The line
    // leaves with a notice rather than being priced and carried to checkout —
    // the same treatment a line whose piece was sold already gets, because the
    // alternative is a customer paying for something the shop has decided it is
    // not selling today.
    // A variant's line asks the variant's own dates (#266).
    const window = variant ? resolveSaleWindow([variant], today) : windows.get(row.id);
    if (window?.open === false) {
      drop(line, "out_of_season");
      continue;
    }

    // No resolvable price (pricing turned off for the type, or the piece lost
    // its price) keeps the snapshot: the piece is still in the bag, and
    // dropping it over a missing number would lose the customer's choice.
    const price = prices.get(keyOf(line));
    const unitPriceMinor = price?.amountMinor ?? line.unitPriceCents;
    if (unitPriceMinor !== line.unitPriceCents) {
      repriced.push({
        productEntryId: line.productEntryId,
        ...(variant ? { productUnitId: variant.id } : {}),
        fromMinor: line.unitPriceCents,
        toMinor: unitPriceMinor,
      });
    }

    lines.push({
      productId: row.id,
      title: row.title,
      slug: row.slug,
      unitPriceMinor,
      lineTotalMinor: unitPriceMinor * line.quantity,
      compareAtMinor: price?.compareAtMinor ?? null,
      onSale: price?.onSale ?? false,
      availability: variant?.availability ?? availability ?? "unknown",
      kind,
      lineKind,
      productUnitId: line.productUnitId,
      lineKey: keyOf(line),
      ...(variant
        ? {
            variant: {
              productUnitId: variant.id,
              optionValues: (variant.optionValues ?? {}) as Record<string, unknown>,
            },
          }
        : {}),
      quantity: line.quantity,
      maxPerOrder: (line.productUnitId && units.get(line.productUnitId)?.maxPerOrder) || null,
    });
  }

  return { lines, removed, staleLines, repriced };
}
