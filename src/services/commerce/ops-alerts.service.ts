import { TAX_RATE_EXPIRING_DAYS_DEFAULT } from "../../config/constants.js";
import { rateMaxAgeDays } from "../currency/rates/refresh.service.js";
import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import {
  countSuccessorRates,
  findExpiringTaxRates,
} from "../../repositories/commerce/tax.repository.js";
import { getDefaultCurrency, listActiveCurrencies } from "../currency/currency.service.js";
import {
  TAX_RATE_EXPIRING_DAYS_KEY,
  getAlertWindowDays,
  isExchangeRateStaleAlertEnabled,
  isShippingRateUnquotableAlertEnabled,
  isStockDriftAlertEnabled,
  isStockLowAlertEnabled,
  isTaxRateExpiringAlertEnabled,
} from "../settings/notification-settings.js";
import { findStockDrift } from "../inventory/reconcile.js";
import { findUnquotableShippingRates } from "../shipping/shipping-admin.service.js";
import { notify } from "../notifications/notify.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../database/prisma.js";

/**
 * The commerce ops-alert sweep (M29 T29.18, extended by M38 T38.3c and #1120).
 * Opt-in, admin-audience checks run on a schedule (mirroring the T16.3 content
 * sweep):
 *
 *   - a DISPLAY currency whose newest rate from the base currency is older than
 *     the stale window (or missing entirely) — storefront conversions to it are
 *     being suppressed;
 *   - a tax rate expiring within the window with no successor queued — a VAT
 *     rate about to silently lapse;
 *   - a unit whose cached stock figure no longer equals the sum of its
 *     movements, which means something changed stock outside the ledger;
 *   - a stored shipping rate checkout cannot convert, so its delivery option
 *     is missing from checkout (#1120).
 *
 * Both are deduped per day (so a six-hourly sweep sends at most one email each),
 * best-effort (a failure never stalls the other check), and the payloads carry
 * only identities and windows — never a rate blob, a provider secret or a VAT id.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface OpsAlertSweepResult {
  staleRates: number;
  expiringTaxRates: number;
  /** Units whose cached figure stopped matching their ledger (M38 T38.3c). */
  stockDrift: number;
  /** Units at or below their low-stock threshold (M38 T38.4a). */
  lowStock: number;
  /** Stored shipping rates checkout cannot quote (#1120). */
  unquotableShippingRates: number;
}

/** A UTC calendar-day stamp (YYYY-MM-DD) for a once-per-day dedupe key. */
function dayStamp(at: Date): string {
  return at.toISOString().slice(0, 10);
}

async function sweepStaleRates(now: Date): Promise<number> {
  if (!(await isExchangeRateStaleAlertEnabled())) return 0;

  const base = await getDefaultCurrency().catch(() => null);
  if (!base) return 0; // nothing to convert from

  // The declared setting, read where the staleness check reads it (F-216).
  const windowDays = await rateMaxAgeDays();
  const threshold = new Date(now.getTime() - windowDays * DAY_MS);

  let alerted = 0;
  for (const currency of await listActiveCurrencies()) {
    if (currency.code === base.code) continue; // no self-conversion

    const rate = await findLatestExchangeRate(base.code, currency.code, now);
    if (rate && rate.effectiveAt > threshold) continue; // fresh enough

    const ageDays = rate ? Math.floor((now.getTime() - rate.effectiveAt.getTime()) / DAY_MS) : null;
    await notify(
      "commerce.exchange_rate.stale",
      {
        currency: currency.code,
        base: base.code,
        ageDays: ageDays === null ? "never recorded" : String(ageDays),
        lastUpdated: rate ? rate.effectiveAt.toISOString().slice(0, 10) : "never",
      },
      { dedupeKey: `exchange-rate-stale:${currency.code}:${dayStamp(now)}` },
    );
    alerted += 1;
  }
  return alerted;
}

async function sweepExpiringTaxRates(now: Date): Promise<number> {
  if (!(await isTaxRateExpiringAlertEnabled())) return 0;

  const windowDays = await getAlertWindowDays(
    TAX_RATE_EXPIRING_DAYS_KEY,
    TAX_RATE_EXPIRING_DAYS_DEFAULT,
  );
  const horizon = new Date(now.getTime() + windowDays * DAY_MS);

  let alerted = 0;
  for (const rate of await findExpiringTaxRates(now, horizon)) {
    if (!rate.validTo) continue; // findExpiringTaxRates only returns dated rows, but keep TS happy
    const successors = await countSuccessorRates(rate.taxClassId, rate.taxZoneId, rate.validTo);
    if (successors > 0) continue; // continuity — nothing to warn about

    const daysLeft = Math.max(0, Math.ceil((rate.validTo.getTime() - now.getTime()) / DAY_MS));
    await notify(
      "commerce.tax_rate.expiring",
      {
        rateName: rate.name,
        taxClass: rate.taxClass.name,
        taxZone: rate.taxZone.name,
        validTo: rate.validTo.toISOString().slice(0, 10),
        daysLeft: String(daysLeft),
      },
      { dedupeKey: `tax-rate-expiring:${rate.id}:${dayStamp(now)}` },
    );
    alerted += 1;
  }
  return alerted;
}

/**
 * Units whose cached stock figure no longer matches their movements (M38 T38.3c
 * AC5).
 *
 * Reports; never corrects. A sweep that quietly fixed the figure would destroy
 * the evidence that something is writing stock outside the ledger's write point
 * — and that is the actual bug, of which the drift is only the symptom.
 *
 * Deduped per UNIT per day, on the same mechanism the two checks above use, so a
 * six-hourly sweep sends one message per drifting unit rather than four.
 */
async function sweepStockDrift(now: Date): Promise<number> {
  if (!(await isStockDriftAlertEnabled())) return 0;

  let alerted = 0;
  for (const row of await findStockDrift()) {
    await notify(
      "commerce.stock.drift",
      {
        code: row.code ?? row.productUnitId,
        cached: String(row.cached),
        ledger: String(row.ledger),
        drift: `${row.drift > 0 ? "+" : ""}${row.drift}`,
      },
      { dedupeKey: `stock-drift:${row.productUnitId}:${dayStamp(now)}` },
    );
    alerted += 1;
  }
  return alerted;
}

/**
 * Units at or below the low-stock threshold an operator set (M38 T38.4a AC1).
 *
 * Deduped per unit per day, which is the entire point: an alert per ORDER is
 * noise, and noise gets muted — so the one time it matters, nobody is reading
 * it. A unit nobody counts (`tracks_quantity` false) has no balance to be low
 * (F-472). A unit that recovers above the threshold and falls again crosses a new
 * day's key and is announced afresh (AC4).
 */
async function sweepLowStock(now: Date): Promise<number> {
  if (!(await isStockLowAlertEnabled())) return 0;

  const low = await prisma.$queryRawUnsafe<
    { id: string; code: string | null; quantity: number; threshold: number }[]
  >(
    `SELECT "id", "code", "quantity", "low_stock_threshold" AS threshold
       FROM "product_units"
      WHERE "low_stock_threshold" IS NOT NULL
        AND "retired_at" IS NULL
        AND "tracks_quantity" = true
        AND "quantity" <= "low_stock_threshold"`,
  );

  let alerted = 0;
  for (const unit of low) {
    await notify(
      "commerce.stock.low",
      {
        code: unit.code ?? unit.id,
        quantity: String(unit.quantity),
        threshold: String(unit.threshold),
      },
      { dedupeKey: `stock-low:${unit.id}:${dayStamp(now)}` },
    );
    alerted += 1;
  }
  return alerted;
}

/**
 * Stored shipping rates checkout cannot quote (#1120).
 *
 * Deduped per rate per day, as its siblings are. A rate that becomes quotable
 * again is simply not found on the next sweep, and one that breaks again on a
 * later day is announced afresh, because a missing delivery option costs sales
 * for as long as it lasts.
 */
async function sweepUnquotableShippingRates(now: Date): Promise<number> {
  if (!(await isShippingRateUnquotableAlertEnabled())) return 0;

  const base = await getDefaultCurrency().catch(() => null);
  // No default, no anchor: `currencyQuotableFor` reports every rate quotable
  // then, and there is nothing to say (#851).
  if (!base) return 0;

  let alerted = 0;
  for (const rate of await findUnquotableShippingRates()) {
    await notify(
      "commerce.shipping_rate.unquotable",
      {
        method: rate.method.title,
        zone: rate.zone.name,
        currency: rate.currencyCode,
        base: base.code,
      },
      { dedupeKey: `shipping-rate-unquotable:${rate.id}:${dayStamp(now)}` },
    );
    alerted += 1;
  }
  return alerted;
}

export async function runCommerceOpsAlerts(now = new Date()): Promise<OpsAlertSweepResult> {
  const result: OpsAlertSweepResult = {
    staleRates: 0,
    expiringTaxRates: 0,
    stockDrift: 0,
    lowStock: 0,
    unquotableShippingRates: 0,
  };
  try {
    result.staleRates = await sweepStaleRates(now);
  } catch (err) {
    logger.error({ err }, "stale-rate ops-alert sweep failed");
  }
  try {
    result.expiringTaxRates = await sweepExpiringTaxRates(now);
  } catch (err) {
    logger.error({ err }, "expiring-tax-rate ops-alert sweep failed");
  }
  try {
    result.stockDrift = await sweepStockDrift(now);
  } catch (err) {
    logger.error({ err }, "stock-drift ops-alert sweep failed");
  }
  try {
    result.lowStock = await sweepLowStock(now);
  } catch (err) {
    logger.error({ err }, "low-stock ops-alert sweep failed");
  }
  try {
    result.unquotableShippingRates = await sweepUnquotableShippingRates(now);
  } catch (err) {
    logger.error({ err }, "unquotable-shipping-rate ops-alert sweep failed");
  }
  return result;
}
