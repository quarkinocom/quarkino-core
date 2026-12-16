/**
 * The wallet ledger arithmetic (M29 T29.17) — pure, DB-free, and the ONE place
 * a balance is defined. Every persisted balance is a projection of these
 * functions over the append-only ledger, so the money can be reasoned about
 * without a database and the same rules protect a unit test and production.
 *
 * Two numbers matter:
 *   - the **settled balance** — Σ credits − Σ debits — the money that is truly
 *     the owner's;
 *   - the **available balance** — settled minus what is currently held — the
 *     money they may still spend. A hold reserves funds without spending them,
 *     so an order in flight can never be paid for twice from the same balance.
 *
 * Nothing here rounds or invents a unit: amounts are integer minor units and
 * every operation is exact.
 */

export type LedgerDirection = "CREDIT" | "DEBIT";
export type HoldState = "ACTIVE" | "RELEASED" | "SETTLED";

export interface LedgerEntryLike {
  direction: LedgerDirection;
  /** Always positive; the direction carries the sign. */
  amountMinor: number;
}

export interface HoldLike {
  status: HoldState;
  amountMinor: number;
}

/** Σ credits − Σ debits. The materialised `balanceMinor` must always equal this. */
export function settledBalance(entries: readonly LedgerEntryLike[]): number {
  let sum = 0;
  for (const e of entries) sum += e.direction === "CREDIT" ? e.amountMinor : -e.amountMinor;
  return sum;
}

/** The sum of holds that are still blocking funds (ACTIVE ones only). */
export function activeHeldAmount(holds: readonly HoldLike[]): number {
  let sum = 0;
  for (const h of holds) if (h.status === "ACTIVE") sum += h.amountMinor;
  return sum;
}

/** Settled minus active holds — what may still be spent or transferred. */
export function availableBalance(
  entries: readonly LedgerEntryLike[],
  holds: readonly HoldLike[],
): number {
  return settledBalance(entries) - activeHeldAmount(holds);
}

/**
 * Whether `amountMinor` may be taken out of a wallet whose current settled and
 * held figures are given. A spend is allowed exactly when the available balance
 * covers it; zero and negatives are never spendable amounts.
 */
export function canSpend(settled: number, held: number, amountMinor: number): boolean {
  return amountMinor > 0 && settled - held >= amountMinor;
}

/** The signed effect a single entry has on the settled balance. */
export function signedAmount(direction: LedgerDirection, amountMinor: number): number {
  return direction === "CREDIT" ? amountMinor : -amountMinor;
}
