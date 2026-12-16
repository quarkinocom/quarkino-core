import { BadRequestError } from "../../utils/app-error.js";

/**
 * Quantity arithmetic in a declared unit (M38 T38.1a).
 *
 * ## A quantity is an integer (D38.1)
 *
 * Every quantity in this milestone is an integer count of its unit's smallest
 * declared increment — 10^-decimals of the unit. 0.5 kg under a unit declaring
 * three decimals is `500`; one piece under a unit declaring zero is `1`.
 *
 * The reason is the ledger. Its only purpose is to reconcile exactly, and
 * integers reconcile by construction. A `Decimal` column would too, but Prisma
 * hands JavaScript a `Decimal` OBJECT, and every arithmetic site downstream
 * then depends on nobody reaching for `+` or `JSON.stringify` — a discipline
 * that holds until the first person in a hurry. Integers cannot be got wrong
 * that way. The Quark precedent keeps `alter`, `fee` and `ratio` in
 * `float(15,2)`, which is the single decision this milestone most firmly
 * refuses.
 *
 * ## Why the arithmetic here is BigInt and not `number`
 *
 * A ratio is not a count, so `ratioToBase` stays an exact decimal — and the
 * moment a conversion multiplies a quantity by one, IEEE-754 would reintroduce
 * exactly the rounding the integer choice was made to avoid. So a ratio is read
 * as its exact decimal STRING, scaled to an integer, and every conversion is a
 * BigInt fraction that is either exact or refused. There is no third outcome:
 * a conversion that would round is an error naming both units, never a rounded
 * answer that reconciles to within a gram.
 */

/** Decimal places `units_of_measure.ratio_to_base` is stored with. */
const RATIO_SCALE = 12n;

/** Ten to the nth, as a BigInt. `n` is small and bounded by the column check. */
function pow10(n: bigint): bigint {
  return 10n ** n;
}

/** The shape the arithmetic needs — a row, or a literal in a test. */
export interface UnitOfMeasureLike {
  /** Stable machine key, used in error messages so a refusal names the units. */
  readonly key: string;
  /** The conversion group. Units convert within one and never across. */
  readonly concept: string;
  /**
   * How many base units one of this unit is, as an EXACT decimal. A Prisma
   * `Decimal` stringifies to one; a `number` does not, which is why this is
   * read through `toString()` and a non-decimal spelling is rejected loudly.
   */
  readonly ratioToBase: { toString(): string };
  /** Fractional places a quantity in this unit may carry. 0 = indivisible. */
  readonly decimals: number;
}

const DECIMAL_STRING = /^(\d+)(?:\.(\d+))?$/;

/**
 * Reads an exact decimal ratio as an integer scaled by {@link RATIO_SCALE}.
 *
 * Throws rather than coercing on anything that is not a plain positive decimal
 * — an exponent, a sign, a `NaN` from a float that lost its way. A ratio nobody
 * can read exactly is not a ratio worth converting through, and failing here is
 * cheaper than a stock figure that is quietly 0.1 g out.
 */
export function scaleRatio(ratio: { toString(): string }): bigint {
  const text = ratio.toString();
  const parsed = DECIMAL_STRING.exec(text);
  if (!parsed) {
    throw new Error(`Unit ratio must be an exact positive decimal, got "${text}".`);
  }
  const [, whole, fraction = ""] = parsed;
  if (fraction.length > Number(RATIO_SCALE)) {
    throw new Error(`Unit ratio "${text}" carries more than ${RATIO_SCALE} decimal places.`);
  }
  const padded = fraction.padEnd(Number(RATIO_SCALE), "0");
  const scaled = BigInt(whole! + padded);
  if (scaled <= 0n) throw new Error(`Unit ratio must be positive, got "${text}".`);
  return scaled;
}

/**
 * Converts an integer quantity from one unit to another within one concept.
 *
 * ```text
 *   qB = qA × ratioA × 10^(decB − decA) ÷ ratioB
 * ```
 *
 * evaluated as a single BigInt fraction so nothing rounds part-way. Refuses a
 * cross-concept conversion (there is no honest answer to "how many kilograms is
 * a piece") and refuses any conversion that does not land exactly on an integer
 * in the target unit's increment — 1 lb is 453.59237 g, which is not a whole
 * number of grams, and saying "454" would be a stock figure the ledger can
 * never reconcile against.
 */
export function convertQuantity(
  quantity: number,
  from: UnitOfMeasureLike,
  to: UnitOfMeasureLike,
): number {
  if (!Number.isSafeInteger(quantity)) {
    throw new BadRequestError({
      messageKey: "inventory.quantity_not_integer",
      params: { unit: from.key },
    });
  }
  if (from.concept !== to.concept) {
    throw new BadRequestError({
      messageKey: "inventory.unit_concept_mismatch",
      params: { from: from.key, to: to.key, fromConcept: from.concept, toConcept: to.concept },
    });
  }
  if (from.key === to.key) return quantity;

  const shift = BigInt(to.decimals) - BigInt(from.decimals);
  let numerator = BigInt(quantity) * scaleRatio(from.ratioToBase);
  let denominator = scaleRatio(to.ratioToBase);
  // The 10^(decB − decA) factor goes on whichever side keeps both integral;
  // a negative exponent is a division, and dividing early would round.
  if (shift >= 0n) numerator *= pow10(shift);
  else denominator *= pow10(-shift);

  if (numerator % denominator !== 0n) {
    throw new BadRequestError({
      messageKey: "inventory.unit_conversion_inexact",
      params: { from: from.key, to: to.key },
    });
  }
  const result = numerator / denominator;
  if (result > BigInt(Number.MAX_SAFE_INTEGER) || result < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new BadRequestError({
      messageKey: "inventory.quantity_out_of_range",
      params: { from: from.key, to: to.key },
    });
  }
  return Number(result);
}

/**
 * Turns a human amount ("0.5 kg") into the integer a quantity column stores,
 * refusing anything finer than the unit declares (AC5).
 *
 * A `piece` declares zero decimals, so half a piece is refused with no
 * configuration at all — which is why a one-of-one shop cannot express a
 * fractional quantity by accident (AC8).
 *
 * Takes the amount as a STRING for the reason `scaleRatio` does: `0.1 + 0.2` is
 * the canonical float surprise, and an inventory API that accepted a JSON
 * number here would inherit it at the boundary.
 */
export function toQuantity(amount: string, unit: UnitOfMeasureLike): number {
  const parsed = DECIMAL_STRING.exec(amount.trim());
  if (!parsed) {
    throw new BadRequestError({
      messageKey: "inventory.quantity_not_a_number",
      params: { amount, unit: unit.key },
    });
  }
  const [, whole, fraction = ""] = parsed;
  if (fraction.length > unit.decimals) {
    throw new BadRequestError({
      messageKey: "inventory.quantity_too_precise",
      params: { amount, unit: unit.key, decimals: unit.decimals },
    });
  }
  return Number(BigInt(whole! + fraction.padEnd(unit.decimals, "0")));
}

/**
 * The inverse of {@link toQuantity} — the stored integer as the decimal string
 * an operator reads. Formatting only; no arithmetic happens here.
 */
export function formatQuantity(quantity: number, unit: UnitOfMeasureLike): string {
  const negative = quantity < 0;
  const digits = String(Math.abs(quantity)).padStart(unit.decimals + 1, "0");
  const whole = digits.slice(0, digits.length - unit.decimals);
  const fraction = unit.decimals > 0 ? `.${digits.slice(digits.length - unit.decimals)}` : "";
  return `${negative ? "-" : ""}${whole}${fraction}`;
}
