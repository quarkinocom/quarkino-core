import { Money } from "../../lib/money/money.js";
import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import { findCurrency, getDefaultCurrency } from "../currency/currency.service.js";
import { ValidationError } from "../../utils/app-error.js";

/**
 * Recording what something cost, in three facts rather than one (M67 T67.1,
 * D67.2, #247).
 *
 * ## The defect this exists to make impossible
 *
 * `StockMovement.unitCostMinor` was a bare integer in a **multi-currency
 * system**. #686 is the same defect, found one milestone earlier and in a less
 * dangerous place: *"a naive sum of minor units across currencies… a €1 charge
 * and a $1 charge add to 200. The figure is not money in any currency."* COGS
 * is a summation over exactly this column, so the identical bug would have
 * landed inside a financial report.
 *
 * The answer is not "pick one". It is what accounting systems do: store the
 * amount **as incurred** — that is what the supplier invoiced and what a person
 * reconciling against the invoice needs — **and** its equivalent in the books'
 * currency, plus the rate connecting them. Every aggregation then reads one
 * column, always denominated in one currency, and summing two currencies stops
 * being a mistake anybody can make because there is nowhere to make it.
 *
 * ## 🔴 The single-currency shop is asked nothing
 *
 * A Toman-only instance has one active currency and it is the base. The cost's
 * currency **is** the base currency, the rate is identity, no lookup happens
 * and no field is shown. This is an acceptance criterion (AC 3a) and not an
 * aspiration: a multi-currency design that taxes the simplest customer has
 * failed, and the tax is usually paid in a required dropdown with one option.
 *
 * ## A typed rate belongs to that cost alone
 *
 * When an operator overrides the suggested rate — their bank's actual rate that
 * day — it is stored **on the cost** and no `ExchangeRate` row is written
 * (AC 3b). One invoice's rate is not the rate the rest of the shop should price
 * with, and changing the general rate is a separate, deliberate act with its
 * own place.
 */

/** What a recorded cost stores. Three facts and the row the rate came from. */
export interface CostTriple {
  /** The amount as incurred, in the incurring currency's minor units. */
  unitCostMinor: number;
  /** The currency it was incurred in. */
  costCurrencyCode: string;
  /** The same amount in the instance's base currency. The ONLY column that sums. */
  unitCostBaseMinor: number;
  /** The `ExchangeRate` row used — null for identity and for an override. */
  costRateId: string | null;
  /** The rate actually applied, kept beside the id so the arithmetic survives it. */
  costRateApplied: string;
}

export interface CostInput {
  amountMinor: number;
  /** Absent means "the base currency" — the single-currency shop's whole experience. */
  currencyCode?: string | null;
  /** The instant whose rate applies. A cost is converted when it is INCURRED. */
  at: Date;
  /**
   * An operator's own rate for this one cost. Recorded here and never written
   * back as an `ExchangeRate` (AC 3b).
   */
  rateOverride?: string | null;
}

/** Positive, whole, and small enough to survive being multiplied by a rate. */
function assertAmount(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new ValidationError({ amountMinor: "inventory.cost_amount_invalid" });
  }
}

/**
 * Turn an incurred amount into the triple that gets stored.
 *
 * Refuses rather than guesses when no rate exists. Coercing at today's rate
 * would invent a number, and treating the cost as zero would produce a margin
 * of 100% — the most flattering possible wrong answer, and therefore the one
 * least likely to be questioned (AC 6's reasoning, one layer earlier).
 */
export async function resolveCostTriple(input: CostInput): Promise<CostTriple> {
  assertAmount(input.amountMinor);
  const base = await getDefaultCurrency();
  const declared = input.currencyCode?.trim().toUpperCase();

  if (!declared || declared === base.code) {
    // 🔴 No SOURCE lookup, no rate read, no question asked — the identity
    // conversion is not a conversion. The instance default above is still
    // required and still throws when there is none, and that is deliberate:
    // the triple exists so a stored cost names its currency, and an instance
    // with no default currency has no honest name to write. Recording the bare
    // integer instead is #686 exactly — the defect this column set replaces.
    //
    // (An earlier version of this comment claimed the opposite, that "an
    // instance that has never touched the currency table still records costs".
    // The code never did that; `getDefaultCurrency()` is the first line of the
    // function. The gate caught it through four M38 tests that build an item
    // with a cost on an empty database.)
    return {
      unitCostMinor: input.amountMinor,
      costCurrencyCode: base.code,
      unitCostBaseMinor: input.amountMinor,
      costRateId: null,
      costRateApplied: "1",
    };
  }

  // `currencyCode` is on the body of every write that reaches here, so an
  // unknown one is a field error beside `amountMinor` above rather than a 404
  // from the shared lookup (#859).
  const source = await findCurrency(declared);
  if (!source) {
    throw new ValidationError(
      { currencyCode: "currency.not_found" },
      { messageKey: "currency.not_found", params: { code: declared } },
    );
  }

  if (input.rateOverride != null && input.rateOverride !== "") {
    const converted = Money.of(input.amountMinor, source).convertTo(base, input.rateOverride);
    return {
      unitCostMinor: input.amountMinor,
      costCurrencyCode: source.code,
      unitCostBaseMinor: converted.amountMinor,
      // Null on purpose. The rate came from a person, not from a row, and
      // writing one would make one invoice's bank rate the shop's price rate.
      costRateId: null,
      costRateApplied: String(input.rateOverride),
    };
  }

  const rate = await findLatestExchangeRate(source.code, base.code, input.at);
  if (!rate) {
    // Refused, not guessed. Coercing at today's rate invents a number, and
    // treating the cost as zero produces a margin of 100%.
    throw new ValidationError({ costCurrencyCode: "inventory.cost_rate_missing" });
  }
  const applied = rate.rate.toString();
  return {
    unitCostMinor: input.amountMinor,
    costCurrencyCode: source.code,
    unitCostBaseMinor: Money.of(input.amountMinor, source).convertTo(base, applied).amountMinor,
    costRateId: rate.id,
    costRateApplied: applied,
  };
}

/**
 * The cost of undoing something, at the rate the original was recorded at
 * (D67.2b, AC 5a).
 *
 * A return, a correction or a write-off of stock bought at last spring's rate
 * reverses at **that** rate. Convert at today's and a foreign-exchange movement
 * is booked as a change in margin — two entirely different things that a report
 * must not merge, and the merge is invisible because both are just numbers
 * getting bigger or smaller.
 *
 * Takes the original triple rather than re-deriving it: the rate row may have
 * been corrected since, and the reversal must match what was actually booked.
 */
export function reverseCostTriple(original: {
  unitCostMinor: number;
  costCurrencyCode: string;
  unitCostBaseMinor: number;
  costRateId: string | null;
  costRateApplied: string;
}): CostTriple {
  return {
    unitCostMinor: original.unitCostMinor,
    costCurrencyCode: original.costCurrencyCode,
    unitCostBaseMinor: original.unitCostBaseMinor,
    costRateId: original.costRateId,
    costRateApplied: original.costRateApplied,
  };
}
