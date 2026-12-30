import { prisma } from "../../../database/prisma.js";
import { logger } from "../../../lib/logger.js";
import { notify } from "../../notifications/notify.js";
import { contactLabel } from "../../notifications/record-contact.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import { claimWord } from "./claim-word.js";

/**
 * Watching the return queue age (M51 T51.8a, #317).
 *
 * M40 gave the claim queue an age filter and nothing that looks at it, which
 * means old claims are visible to whoever thinks to filter for them. This is the
 * alarm.
 *
 * ## Three properties, one row
 *
 * `ClaimAgeingAlert` is the record, the already-alerted guard and the lock
 * between two sweeping workers, and it is all three because its unique key is
 * `(claim, state, threshold)`:
 *
 *  - **Recorded, not only sent** (#317 AC8): the row keeps the state, the
 *    reason and the age it actually reached, so "how long do claims take, by
 *    reason" is answerable from rows rather than from somebody's inbox.
 *  - **Never re-announced** (#317 AC2): a threshold crossed once has a row, and
 *    the next sweep skips it. An alarm that fires hourly is an alarm somebody
 *    mutes, and a muted alarm is worse than none.
 *  - **Claimed, not locked** (#317 AC5): two workers both INSERT, one loses on
 *    P2002 and does not send. The guarantee is the database's, not a convention
 *    every future caller has to remember.
 *
 * ## Terminal is read, never compared
 *
 * `ClaimState.isTerminal` decides whether a claim is still waiting (#317 AC4).
 * Comparing state KEYS would be a second list of what "finished" means, and it
 * would be wrong the first time an owner adds a state — which M40 built the
 * workflow as rows specifically to allow.
 */

export interface ClaimSlaReport {
  /** Claims that crossed a threshold nobody had recorded yet. */
  alerted: number;
  /** Thresholds already recorded — the quiet, and correct, common case. */
  alreadyKnown: number;
}

const MINUTE_MS = 60_000;

export async function sweepClaimSla(now: Date = new Date()): Promise<ClaimSlaReport> {
  const report: ClaimSlaReport = { alerted: 0, alreadyKnown: 0 };

  // Only states an owner has actually configured a threshold for, and only
  // states a claim can still be waiting in. Both are read from the rows.
  const watched = await prisma.claimState.findMany({
    where: { isTerminal: false, NOT: { slaThresholdsMinutes: { isEmpty: true } } },
  });
  if (watched.length === 0) return report;

  for (const state of watched) {
    // Descending, so the HIGHEST threshold a claim has crossed is the one it is
    // announced at. Announcing the lowest would mean a claim four days overdue
    // arrives as "one day overdue", and the escalation would then have to catch
    // up one sweep at a time.
    const thresholds = [...state.slaThresholdsMinutes].sort((a, b) => b - a);
    const oldest = new Date(now.getTime() - Math.min(...thresholds) * MINUTE_MS);

    const overdue = await prisma.claim.findMany({
      where: { stateKey: state.key, stateSince: { lte: oldest } },
      include: { reason: true },
      orderBy: { stateSince: "asc" },
      take: 500,
    });

    for (const claim of overdue) {
      const ageMinutes = Math.floor((now.getTime() - claim.stateSince.getTime()) / MINUTE_MS);
      const crossed = thresholds.find((threshold) => ageMinutes >= threshold);
      if (crossed === undefined) continue;

      const claimed = await claimAgeingAlert({
        claimId: claim.id,
        stateKey: state.key,
        reasonKey: claim.reasonKey,
        thresholdMinutes: crossed,
        ageMinutes,
        alertedAt: now,
      });
      if (!claimed) {
        report.alreadyKnown += 1;
        continue;
      }

      await notify("claim.ageing", {
        claimNumber: claim.claimNumber,
        stateName: await claimWord(state),
        ageHours: String(Math.floor(ageMinutes / 60)),
        customer: contactLabel(claim),
        reasonName: await claimWord(claim.reason),
      });
      report.alerted += 1;
    }
  }

  if (report.alerted > 0) logger.info({ ...report }, "claim SLA sweep");
  return report;
}

/**
 * Take this (claim, state, threshold), or return false because somebody has.
 *
 * The INSERT is the claim. Reading first and writing second leaves a window two
 * workers both pass through, and two workers is the normal case the moment
 * there are two — the same shape `claimOccurrence` uses for a reminder.
 */
async function claimAgeingAlert(input: {
  claimId: string;
  stateKey: string;
  reasonKey: string;
  thresholdMinutes: number;
  ageMinutes: number;
  alertedAt: Date;
}): Promise<boolean> {
  try {
    await prisma.claimAgeingAlert.create({ data: input });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) {
      return false;
    }
    throw err;
  }
}
