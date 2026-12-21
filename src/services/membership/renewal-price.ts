import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { resolveProductKind } from "../catalog/product-kind.js";
import { buildPriceContext, resolvePriceFor } from "../catalog/price.service.js";
import { composeOrder, type AddressSnapshot } from "../order/order-composition.js";

/**
 * What one renewal of a membership costs this member (F-158).
 *
 * The renewal read the product's raw `price_cents` and a currency of "EUR" when
 * none was set: no customer group, no price list, no tax. The charge could be
 * less than the member's own price, in a currency they never bought in, and
 * leave the tax out of what a document would have to say.
 *
 * It is the checkout's own pricing now, not a second copy of it:
 *
 *  - the PRICE is the catalogue's price service for this member (their customer
 *    group, its price list, the campaigns in force), in the currency of the
 *    subscription's first order, else the instance's default one;
 *  - the TAX is `composeOrder`'s, which is what checkout and the order desk
 *    call, from the member's tax profile and the place of the first order.
 *
 * Returns null when the price cannot be resolved. A caller charges nothing then:
 * guessing an amount is the one thing a money path must never do.
 */
export interface RenewalPrice {
  /** What the member pays: net plus tax, or the price itself where it includes tax. */
  amountMinor: number;
  netMinor: number;
  taxMinor: number;
  currencyCode: string;
  /**
   * What an invoice for this charge needs beyond the amounts, frozen with the
   * price (F-159): the composed order's rules, the tax split and the line it
   * prints. JSON, because it is stored on the cycle.
   */
  basis: RenewalInvoiceBasis;
}

export interface RenewalInvoiceBasis {
  rulesSnapshot: unknown;
  taxBreakdown: unknown;
  lineTitle: string;
  lineKind: string;
  taxClassKey: string | null;
}

export interface RenewalPriceInput {
  userId: string;
  productEntryId: string | null;
  /** The order that sold the membership, which fixes the currency and the place. */
  firstOrderId: string | null;
  at?: Date;
}

/** The two-letter country an order was taxed in, from the snapshot it froze. */
function countryOfOrder(order: { shipTo: unknown; taxSnapshot: unknown }): string | null {
  const ship = order.shipTo as { countryCode?: unknown } | null;
  if (typeof ship?.countryCode === "string" && ship.countryCode.length === 2) {
    return ship.countryCode;
  }
  const snapshot = order.taxSnapshot as { place?: { countryCode?: unknown } } | null;
  const place = snapshot?.place?.countryCode;
  return typeof place === "string" && place.length === 2 ? place : null;
}

export async function resolveRenewalPrice(input: RenewalPriceInput): Promise<RenewalPrice | null> {
  if (!input.productEntryId) return null;
  const at = input.at ?? new Date();
  try {
    const entry = await prisma.entry.findUnique({
      where: { id: input.productEntryId },
      select: { id: true, title: true, data: true },
    });
    if (!entry) return null;
    const first = input.firstOrderId
      ? await prisma.order.findUnique({
          where: { id: input.firstOrderId },
          select: { currency: true, shipTo: true, taxSnapshot: true },
        })
      : null;

    const context = await buildPriceContext({
      typeKey: PRODUCT_TYPE_KEY,
      userId: input.userId,
      ...(first?.currency ? { currency: first.currency } : {}),
      at,
    });
    // An instance with no currency at all prices in "XXX": nothing to charge in.
    if (context.currency.code === "XXX") return null;
    const data = (entry.data ?? {}) as Record<string, unknown>;
    const price = await resolvePriceFor({ id: entry.id, data, typeKey: PRODUCT_TYPE_KEY }, context);
    if (!price || !Number.isInteger(price.amountMinor) || price.amountMinor <= 0) return null;

    const country = first ? countryOfOrder(first) : null;
    const ship = first?.shipTo as AddressSnapshot | null;
    const composition = await composeOrder({
      userId: input.userId,
      currency: price.currency,
      priceContext: context,
      lines: [
        {
          id: entry.id,
          productEntryId: entry.id,
          quantity: 1,
          unitPriceMinor: price.amountMinor,
          kind: resolveProductKind(data),
        },
      ],
      discountMinor: 0,
      couponCodes: [],
      // A renewal quotes no courier and asks for no customer details: nothing is
      // being shipped, and the member is not at a checkout.
      requireShippingSelection: false,
      ...(ship?.address1 && ship.city && ship.zip && ship.countryCode
        ? { shipping: { address: ship } }
        : {}),
      ...(country ? { customerLocation: { billingCountry: country } } : {}),
    });
    const line = composition.money.lines[0];
    if (!line || composition.money.totalMinor <= 0) return null;
    return {
      amountMinor: composition.money.totalMinor,
      netMinor: composition.money.netMinor,
      taxMinor: composition.money.taxMinor,
      currencyCode: price.currency.code,
      basis: {
        rulesSnapshot: composition.rulesSnapshot ?? null,
        taxBreakdown: composition.money.breakdown,
        lineTitle: entry.title,
        lineKind: resolveProductKind(data),
        taxClassKey: line.taxClassKey,
      },
    };
  } catch (error) {
    // Not resolvable is an answer, not a crash: the sweep charges nothing and
    // an operator reads the log.
    logger.error(
      { productEntryId: input.productEntryId, error },
      "a renewal price could not be resolved",
    );
    return null;
  }
}
