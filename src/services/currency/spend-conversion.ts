import { Money } from "../../lib/money/money.js";
import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import { getCurrency } from "./currency.service.js";
import type { ConvertedSpend, SpendRow, UnconvertibleSpend } from "../../lib/money/spend.js";

/**
 * Turning a metered ledger's spend into money (M68 T68.3, #686).
 *
 * ## The defect this exists to remove
 *
 * Both spend alerts compared a **naive sum of minor units across currencies**
 * against a threshold of the same kind. A €1 charge and a $1 charge added to
 * 200. That number is not money in any currency, and the alert that reads it is
 * the control the owner's uncapped-spend policy rests its whole weight on — a
 * policy that declines a ceiling depends entirely on the spend being visible
 * and correctly bounded, so an alarm on a meaningless quantity fires at the
 * wrong point in both directions and eventually trains an operator to mute it.
 *
 * It was latent while an instance billed in one currency, and lived in **two**
 * places: `notificationAttempt` (#686 as reported) and `modelUsage`, whose
 * `currencyCode` is not even nullable. Fixing one and leaving the other would
 * be shipping half a fix and calling the other half a milestone boundary.
 *
 * ## Where the rate comes from, and why it is one instant
 *
 * The COST is frozen at send time — it is written on the attempt row by the
 * provider and never revised — so nothing here re-prices anything. What this
 * does is convert those frozen costs into one currency, at the newest rate
 * effective on or before ONE instant per call.
 *
 * ⚠️ That is deliberately not "the rate in effect when each attempt was made",
 * which is what #686 AC 1 asks for in as many words. Its own AC 4 and AC 6 ask
 * that the alert and #349's report agree and call one function, and the report
 * converts at `min(window.to, now)` per source currency. Per-attempt rates
 * would make the two disagree by construction. The purpose behind AC 1 survives
 * in both dimensions that matter: the cost is what was charged at the time, and
 * a closed period never converts at today's rate. Recorded as D68.5 and the
 * criterion is being amended.
 *
 * ## 🔒 An unconvertible row is NAMED, never dropped and never coerced
 *
 * A currency with no rate on or before the instant is kept whole and reported
 * separately. Silently excluding it would be the same defect one step over — a
 * total that is quietly not the total — and coercing it at today's rate would
 * invent a number. The caller decides what to say about it; what it may not do
 * is not know.
 *
 * The shapes it answers in, and the one-line rendering of what could not be
 * converted, are in the money library (`lib/money/spend.ts`). The converter is
 * the kernel's, as the currencies and rates it reads are (M76 T76.2,
 * IDEA-76.4): the ledgers, their alerts and the cost report convert with
 * commerce on or off.
 */

/**
 * Convert a grouped ledger's spend into one currency.
 *
 * One lookup per SOURCE currency rather than per row: a period has a handful of
 * currencies and a rate read is a query.
 */
export async function convertSpend(
  rows: readonly SpendRow[],
  targetCurrency: string,
  at: Date,
): Promise<ConvertedSpend> {
  const target = targetCurrency.trim().toUpperCase();
  const unconvertible: UnconvertibleSpend[] = [];
  const rateOf = new Map<string, { rate: string; asOf: string | null }>();
  let convertedMinor = 0;
  let uncostedRows = 0;

  /**
   * 🔒 THE TARGET CURRENCY IS LOOKED UP LAZILY, AND THAT IS A CORRECTNESS
   * DECISION rather than an optimisation.
   *
   * Spend already denominated in the target needs no rate and no minor-unit
   * scale: the sum IS money in that currency. Requiring a configured `Currency`
   * row before adding it up would mean an instance that bills in one currency
   * and has never touched the currency table — which is every instance today,
   * and both automation ledgers by construction, since they write
   * `usageCurrency` onto every row — reports a spend of ZERO and its alarm
   * never fires.
   *
   * That is a fail-open on the one control the uncapped-spend policy rests on,
   * introduced by the fix meant to strengthen it. So the currency table is
   * consulted only when something actually has to be converted.
   */
  let resolvedTarget: Awaited<ReturnType<typeof getCurrency>> | null | undefined;
  const loadTarget = async () => {
    if (resolvedTarget === undefined) {
      try {
        resolvedTarget = await getCurrency(target);
      } catch {
        // The instance's spend currency is not a configured currency, so there
        // is no scale to convert INTO. Whatever is already in it still counts;
        // everything else becomes unconvertible and is named.
        resolvedTarget = null;
      }
    }
    return resolvedTarget;
  };

  // A currency is looked up at most once even when it appears in several rows,
  // and a FAILED lookup is remembered too — otherwise a period with four rows
  // in an unrated currency costs four identical queries to learn the same
  // nothing.
  const resolved = new Map<string, { rate: string; asOf: string | null } | null>();

  for (const row of rows) {
    if (!row.currencyCode) {
      uncostedRows += 1;
      continue;
    }
    const from = row.currencyCode.trim().toUpperCase();

    if (from === target) {
      convertedMinor += row.costMinor;
      rateOf.set(from, { rate: "1", asOf: null });
      continue;
    }

    const into = await loadTarget();
    if (!into) {
      unconvertible.push({
        currencyCode: from,
        costMinor: row.costMinor,
        reason: "unknown_currency",
      });
      continue;
    }

    if (!resolved.has(from)) {
      const rate = await findLatestExchangeRate(from, into.code, at);
      resolved.set(
        from,
        rate ? { rate: rate.rate.toString(), asOf: rate.effectiveAt.toISOString() } : null,
      );
    }
    const found = resolved.get(from) ?? null;
    if (!found) {
      unconvertible.push({ currencyCode: from, costMinor: row.costMinor, reason: "no_rate" });
      continue;
    }

    let source;
    try {
      source = await getCurrency(from);
    } catch {
      // The provider bills in a currency this instance does not carry, so its
      // minor-unit scale is unknown and any conversion would be a guess about
      // where the decimal point goes.
      unconvertible.push({
        currencyCode: from,
        costMinor: row.costMinor,
        reason: "unknown_currency",
      });
      continue;
    }

    convertedMinor += Money.of(row.costMinor, source).convertTo(into, found.rate).amountMinor;
    rateOf.set(from, found);
  }

  return {
    currency: target,
    convertedMinor,
    unconvertible,
    uncostedRows,
    convertedAt: at,
    rateOf,
  };
}
