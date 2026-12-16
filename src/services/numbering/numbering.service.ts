import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Document numbering (M40 T40.4a).
 *
 * ## The property this file exists to hold
 *
 * A fiscal number is never **burned** and never **reused**. Those are two
 * different failures and the mechanism has to refuse both:
 *
 * - *Burned* — a number allocated by a transaction that then failed. The
 *   sequence acquires a hole nothing recorded, and an auditor reads a hole as a
 *   deleted invoice.
 * - *Reused* — two documents carrying the same number, which is the worse of the
 *   two and is what the mechanism this replaces actually did. `nextInvoiceNumber`
 *   counted rows with a prefix and added one, so freeing a number handed it
 *   straight to the next document.
 *
 * ## Why not a Postgres sequence
 *
 * `nextval()` deliberately does not roll back — that is what makes it fast and
 * non-blocking, and it is precisely the wrong behaviour here. A failed issue
 * would burn a number every time.
 *
 * What is used instead is a single atomic statement against the series ROW:
 *
 * ```sql
 * UPDATE numbering_series SET current_value = … + 1 WHERE key = $1 RETURNING …
 * ```
 *
 * Executed inside the issuing transaction, it gives all three properties at
 * once. The row lock serialises two simultaneous issuers, so they take
 * consecutive numbers with no retry loop. The `RETURNING` makes it one
 * round-trip with no read-then-write window. And because it is *in* the
 * transaction, a rollback returns the counter and the next document takes the
 * number the failed one would have had.
 *
 * The cost is honest and worth naming: two issues against one series are
 * serialised for the length of the enclosing transaction. That is the price of
 * a gapless sequence, and it is why the enclosing transaction must not do
 * anything slow — a provider call belongs in a `pre` effect, before the
 * transaction opens.
 */

/** The literal period of a series that never resets — one unbroken run. */
export const PERIOD_ALL = "all";

/** The series the default seed declares, one per document kind (D40.2). */
export const INVOICE_SERIES_KEY = "invoice";
export const CREDIT_NOTE_SERIES_KEY = "credit_note";

/** A number, and everything needed to render and to audit it. */
export interface AllocatedNumber {
  seriesId: string;
  seriesKey: string;
  /** The period the counter was in — `2026`, or `all` for a NEVER series. */
  periodKey: string;
  /** The ordinal within `(series, period)`. Unique there, and never reused. */
  number: number;
  /** The rendered form: `INV-2026-000001`. */
  formatted: string;
}

interface SeriesRow {
  id: string;
  key: string;
  prefix: string;
  padding: number;
  separator: string;
  reset_policy: "NEVER" | "YEARLY";
  period_key: string;
  current_value: number;
}

/**
 * The period a document issued at `at` belongs to, under a series' reset policy.
 *
 * Deliberately UTC and Gregorian, and deliberately NOT the report calendar
 * (`services/reports/period.ts` offers Jalali and a shop timezone). A fiscal
 * sequence's period is a property of the SERIES, fixed when it was declared; a
 * report's period is a question somebody asks afterwards and may ask two ways.
 * Reading a document's series period from a viewer's calendar preference would
 * make the same document belong to two years.
 */
export function periodKeyFor(policy: "NEVER" | "YEARLY", at: Date): string {
  return policy === "YEARLY" ? String(at.getUTCFullYear()) : PERIOD_ALL;
}

/** `INV` + `-` + `2026` + `-` + `000001`; a NEVER series omits the period part. */
export function formatNumber(
  series: { prefix: string; padding: number; separator: string },
  periodKey: string,
  value: number,
): string {
  const digits = String(value).padStart(series.padding, "0");
  const parts =
    periodKey === PERIOD_ALL ? [series.prefix, digits] : [series.prefix, periodKey, digits];
  return parts.join(series.separator);
}

/**
 * Takes the next number in `seriesKey`, inside the caller's transaction.
 *
 * The transaction client is REQUIRED rather than optional, and that is the
 * design: an allocation outside the transaction that writes the document is an
 * allocation that survives the document failing, which is the burned-number
 * case. Every caller already has a transaction — it is writing a document — so
 * it passes it.
 *
 * The reset is part of the same statement. `CASE WHEN period_key = $period THEN
 * current_value + 1 ELSE 1 END` means a series crossing 31 December restarts at
 * 1 without any process having to notice the boundary first — there is no
 * read-then-decide for two concurrent issuers to interleave inside.
 */
export async function allocateNumber(
  tx: Prisma.TransactionClient,
  seriesKey: string,
  at: Date = new Date(),
): Promise<AllocatedNumber> {
  // The policy decides the period, and the policy lives on the row — so the row
  // is read first. This read does NOT create a race with the UPDATE below: the
  // UPDATE recomputes the comparison itself against whatever `period_key` holds
  // when it takes the lock, so a concurrent allocation that rolls the year over
  // between these two statements is absorbed rather than lost.
  const series = await tx.numberingSeries.findUnique({
    where: { key: seriesKey },
    select: { resetPolicy: true },
  });
  if (!series) {
    throw new NotFoundError({ messageKey: "numbering.series_not_found" });
  }
  const period = periodKeyFor(series.resetPolicy, at);

  // `period_key <= $period` is the guard against going BACKWARDS, and it is
  // load-bearing rather than defensive. Without it, allocating into an earlier
  // period would reset the counter to 1 and set the series back to that period
  // — so the next allocation in the current one would restart too and hand out
  // numbers documents already carry. A duplicate fiscal number is the one
  // failure worse than a gap.
  //
  // It is also the right business rule: a closed period's sequence cannot have
  // a document inserted into it after the fact. A historical document keeps the
  // number it was issued with (T40.2d) rather than drawing a new one.
  //
  // `current_value = 0` is the exemption a series that has issued NOTHING
  // needs. A fresh series starts at the literal period `all`, which sorts ABOVE
  // every four-digit year, so without it the very first invoice of the instance
  // would be refused by a guard meant for closed periods.
  const rows = await tx.$queryRaw<SeriesRow[]>`
    UPDATE numbering_series
       SET current_value = CASE WHEN period_key = ${period} THEN current_value + 1 ELSE 1 END,
           period_key    = ${period},
           updated_at    = NOW()
     WHERE key = ${seriesKey}
       AND (current_value = 0 OR period_key <= ${period})
    RETURNING id, key, prefix, padding, separator, reset_policy, period_key, current_value
  `;
  const row = rows[0];
  if (!row) {
    throw new ConflictError({
      messageKey: "numbering.period_closed",
      params: { series: seriesKey, period },
    });
  }

  return {
    seriesId: row.id,
    seriesKey: row.key,
    periodKey: row.period_key,
    number: row.current_value,
    formatted: formatNumber(row, row.period_key, row.current_value),
  };
}

/**
 * Records that a number will never carry a document (M40 T40.4b).
 *
 * ## Why this cannot run in the transaction that failed
 *
 * The obvious implementation writes the void inside the transaction that is
 * rolling back, which discards it — silently, and only ever discovered by the
 * audit. So this opens its OWN transaction and is called from outside the
 * failed one.
 *
 * In practice it is rarely needed: allocation is in-transaction, so a rollback
 * returns the number rather than leaving a hole. What it records is the case
 * that genuinely cannot be undone — a number whose transaction COMMITTED and
 * whose document was afterwards withdrawn, or one an operator retires by hand.
 */
export async function voidNumber(input: {
  seriesKey: string;
  periodKey: string;
  number: number;
  reason: string;
  actorId?: string | null;
}): Promise<void> {
  const reason = input.reason.trim();
  // A void with no reason is a hole with a row in front of it — it answers the
  // audit's question with "somebody voided this" and nothing more, which is
  // exactly the silence the void exists to end.
  if (!reason) throw new ValidationError({ reason: "numbering.void_reason_required" });

  const series = await prisma.numberingSeries.findUnique({
    where: { key: input.seriesKey },
    select: { id: true },
  });
  if (!series) throw new NotFoundError({ messageKey: "numbering.series_not_found" });

  try {
    await prisma.numberVoid.create({
      data: {
        seriesId: series.id,
        periodKey: input.periodKey,
        number: input.number,
        reason,
        actorId: input.actorId ?? null,
      },
    });
  } catch (error) {
    // Voiding the same number twice is the caller retrying, not a new fact. The
    // first reason stands: a second one would let the audit report a number as
    // voided for two different reasons.
    if (isUniqueViolation(error)) {
      return;
    }
    throw error;
  }
}

/**
 * Moves a series' counter past a number already in use, once (T40.4c).
 *
 * Only ever moves it FORWARD. Lowering a counter would hand out a number some
 * document already carries, and a duplicate fiscal number is the one failure
 * worse than a gap.
 */
export async function raiseSeriesFloor(
  tx: Prisma.TransactionClient,
  seriesKey: string,
  periodKey: string,
  atLeast: number,
): Promise<void> {
  const updated = await tx.$executeRaw`
    UPDATE numbering_series
       SET current_value = ${atLeast},
           period_key    = ${periodKey},
           updated_at    = NOW()
     WHERE key = ${seriesKey}
       AND period_key = ${periodKey}
       AND current_value < ${atLeast}
  `;
  if (updated === 0) {
    // Either the counter is already past it (fine, and the common case on a
    // re-run) or the series is counting a different period, which the caller
    // has to resolve rather than have silently overwritten.
    const series = await tx.numberingSeries.findUnique({
      where: { key: seriesKey },
      select: { periodKey: true, currentValue: true },
    });
    if (!series) throw new NotFoundError({ messageKey: "numbering.series_not_found" });
    if (series.periodKey !== periodKey && series.currentValue > 0) {
      throw new ConflictError({ messageKey: "numbering.series_period_mismatch" });
    }
    if (series.periodKey !== periodKey) {
      await tx.numberingSeries.update({
        where: { key: seriesKey },
        data: { periodKey, currentValue: atLeast },
      });
    }
  }
}
