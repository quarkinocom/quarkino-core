import { readContentTypeConfig } from "../../modules/content/public/content-type-config.js";
import { counted, defineCurrencyUse } from "../currency/uses/define.js";

/**
 * Commerce's data that holds a currency (M76 T76.2): what the kernel's currency
 * administration asks before it deactivates a currency or changes its minor
 * unit, whether or not commerce is enabled. Moved here from the currency admin
 * service (M29 T29.5), which read commerce's orders and the content types'
 * sale config itself; the reads are the ones it made.
 *
 * Since #1331 (BUG-MONEY-01), every commerce table that stores integer minor
 * units beside a currency column has its check, measured from the schema: a
 * minor-unit change rescales each of them, not only orders. Each guards
 * `minorUnit`. Only money still to be paid out or spent also forbids switching
 * the currency off: a refund or a charge in flight (a wallet balance, a
 * deposit and a payment are their own modules'). A record (an invoice, a price,
 * a shipment's cost) keeps its currency row, readable, when the currency stops
 * being offered.
 *
 * A row whose amounts are its parent's currency (an order's lines, a wallet's
 * ledger) is held by the parent's check.
 *
 * 🔒 Every check only reads, through the client it is handed.
 */

/** Orders denominated in the currency: the money that exists in it. */
export const orderCurrencyUse = defineCurrencyUse({
  key: "commerce.orders",
  // A currency's minor unit decides what its stored integers MEAN; changing
  // it after money exists in it would silently rescale every amount by 10^n.
  guards: ["deactivate", "minorUnit"],
  async find({ code }, db) {
    const orders = await db.order.count({ where: { currency: code } });
    return orders > 0 ? [`orders:${orders}`] : [];
  },
});

/** Shop types whose sale config prices in the currency, or offers it for display. */
export const saleConfigCurrencyUse = defineCurrencyUse({
  key: "commerce.sale-config",
  guards: ["deactivate"],
  async find({ code }, db) {
    const types = await db.contentType.findMany({ select: { key: true, config: true } });
    const found: string[] = [];
    for (const type of types) {
      const sale = readContentTypeConfig(type.config).sale;
      if (!sale) continue;
      const main = sale.values.currency_main;
      const display = sale.values.currency_display;
      if (main === code || (Array.isArray(display) && display.includes(code))) {
        found.push(`contentType:${type.key}`);
      }
    }
    return found;
  },
});

/** A refund written before its gateway answers: money in flight, paid out in its currency. */
export const refundAttemptCurrencyUse = defineCurrencyUse({
  key: "commerce.order-refund-attempts",
  guards: ["deactivate", "minorUnit"],
  async find({ code, change }, db) {
    const count = await db.orderRefundAttempt.count({
      where: { currencyCode: code, ...(change === "deactivate" ? { outcome: "PENDING" } : {}) },
    });
    return counted("orderRefundAttempts", count);
  },
});

/** Invoices and credit notes: issued figures, kept as issued. */
export const legalDocumentCurrencyUse = defineCurrencyUse({
  key: "commerce.legal-documents",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted("legalDocuments", await db.legalDocument.count({ where: { currency: code } }));
  },
});

/** A membership renewal charge: a pending one is money in flight. */
export const subscriptionChargeCurrencyUse = defineCurrencyUse({
  key: "commerce.subscription-charge-attempts",
  guards: ["deactivate", "minorUnit"],
  async find({ code, change }, db) {
    const count = await db.subscriptionChargeAttempt.count({
      where: { currencyCode: code, ...(change === "deactivate" ? { outcome: "PENDING" } : {}) },
    });
    return counted("subscriptionChargeAttempts", count);
  },
});

/** A renewal cycle's amounts (F-159): issued figures, kept as issued. */
export const subscriptionCycleCurrencyUse = defineCurrencyUse({
  key: "commerce.subscription-cycles",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "subscriptionCycles",
      await db.subscriptionCycle.count({ where: { currencyCode: code } }),
    );
  },
});

/** Authored prices, and the daily price series. */
export const entryPriceCurrencyUse = defineCurrencyUse({
  key: "commerce.entry-prices",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted("entryPrices", await db.entryPrice.count({ where: { currencyCode: code } }));
  },
});

export const entryPriceHistoryCurrencyUse = defineCurrencyUse({
  key: "commerce.entry-price-history",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "entryPriceHistory",
      await db.entryPriceHistory.count({ where: { currencyCode: code } }),
    );
  },
});

/** A gift packaging option's prices, one per currency, in that currency's minor units. */
export const giftPackagingPriceCurrencyUse = defineCurrencyUse({
  key: "commerce.gift-packaging-prices",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "giftPackagingPrices",
      await db.giftPackagingPrice.count({ where: { currencyCode: code } }),
    );
  },
});

/** Amount-based sales (FIXED, PRICE_OVERRIDE): a percentage carries no currency. */
export const campaignCurrencyUse = defineCurrencyUse({
  key: "commerce.campaigns",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted("campaigns", await db.campaign.count({ where: { currencyCode: code } }));
  },
});

/** What a delivery costs, and what a shipment cost. */
export const shippingRateCurrencyUse = defineCurrencyUse({
  key: "commerce.shipping-rates",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted("shippingRates", await db.shippingRate.count({ where: { currencyCode: code } }));
  },
});

export const shipmentCurrencyUse = defineCurrencyUse({
  key: "commerce.shipments",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted("shipments", await db.shipment.count({ where: { currencyCode: code } }));
  },
});

/** Stock costs at acquisition, in the currency the supplier billed. */
export const stockMovementCurrencyUse = defineCurrencyUse({
  key: "commerce.stock-movements",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "stockMovements",
      await db.stockMovement.count({ where: { costCurrencyCode: code } }),
    );
  },
});

export const inventoryItemCurrencyUse = defineCurrencyUse({
  key: "commerce.inventory-items",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "inventoryItems",
      await db.inventoryItem.count({ where: { acquisitionCurrencyCode: code } }),
    );
  },
});

export const COMMERCE_CURRENCY_USES = Object.freeze([
  orderCurrencyUse,
  saleConfigCurrencyUse,
  refundAttemptCurrencyUse,
  legalDocumentCurrencyUse,
  subscriptionChargeCurrencyUse,
  subscriptionCycleCurrencyUse,
  entryPriceCurrencyUse,
  entryPriceHistoryCurrencyUse,
  campaignCurrencyUse,
  shippingRateCurrencyUse,
  shipmentCurrencyUse,
  stockMovementCurrencyUse,
  inventoryItemCurrencyUse,
  giftPackagingPriceCurrencyUse,
]);
