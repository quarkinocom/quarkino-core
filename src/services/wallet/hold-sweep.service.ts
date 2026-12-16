import { logger } from "../../lib/logger.js";
import { expireHold, listExpiredHolds } from "../../repositories/wallet/wallet.repository.js";
import { notify } from "../notifications/notify.js";

/**
 * The sweep that gives back a hold nobody resolved (M80 T80.3).
 *
 * A module holds money, calls somebody else's service, and captures or
 * releases. A process that dies between the two leaves the money set aside for
 * good: the person cannot spend it, and nothing will ever take it. A hold
 * placed through `walletApi` therefore carries the time it is good until, and
 * this releases the ones whose time is up.
 *
 * Only those. A hold with no expiry is its owner's to resolve on its own
 * clock, as an order's is by its workflow, and is never touched here.
 *
 * An operator is told about each one, with the record it was for: an expired
 * hold means a call whose outcome nobody recorded, and whether the person got
 * what they were about to pay for is a question for a human.
 */

export interface HoldSweepReport {
  /** Holds this run gave back. */
  released: number;
  /** Holds a capture or a release reached first. */
  resolvedMeanwhile: number;
}

/** A page of the sweep. A backlog larger than this is finished by the next run. */
const BATCH = 500;

export async function sweepExpiredHolds(now: Date = new Date()): Promise<HoldSweepReport> {
  const report: HoldSweepReport = { released: 0, resolvedMeanwhile: 0 };
  for (const hold of await listExpiredHolds(now, BATCH)) {
    if (!(await expireHold(hold.id, now))) {
      report.resolvedMeanwhile += 1;
      continue;
    }
    report.released += 1;
    await notify(
      "wallet.hold_expired",
      {
        holdId: hold.id,
        walletId: hold.walletId,
        amountMinor: String(hold.amountMinor),
        referenceType: hold.referenceType ?? "",
        referenceId: hold.referenceId ?? "",
        heldSince: hold.createdAt.toISOString(),
      },
      // One hold expires once; a run that is retried tells nobody twice.
      { dedupeKey: `wallet-hold-expired:${hold.id}` },
    );
  }
  if (report.released > 0) logger.warn({ ...report }, "wallet holds expired and were released");
  return report;
}
