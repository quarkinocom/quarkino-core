import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * The processed-event table, as a CLAIM rather than a lookup (#882, W3.4).
 *
 * ## What was wrong
 *
 * The controller asked whether the event existed, handled it, and only then
 * recorded it. Three things follow from that order, and all three were
 * measured:
 *
 *  1. Two concurrent deliveries of one event both see it absent and both handle
 *     it. An order settles two or three times: two stock commits, two coupon
 *     counts, and the customer gets the confirmation email twice.
 *  2. The window is not a few microseconds — it is **the whole handler**,
 *     because the row is written last.
 *  3. The losers then take an uncaught unique violation and answer **500**,
 *     which Stripe reads as a failed delivery and retries, re-entering the
 *     race.
 *
 * `receipts.service.ts` had already written the rule down for this codebase:
 * *"Check-then-insert is the canonical webhook race and it loses under exactly
 * the concurrency a retrying provider produces."* This table's primary key IS
 * the provider's event id, so the constraint that decides the race was already
 * there; only the order of the two statements was wrong.
 *
 * ## Why the claim can be given back
 *
 * A claim that outlives a failed handler is a payment nobody will ever process:
 * the provider's retry arrives, finds the row, and is told the event was
 * handled. So `releaseWebhookEvent` exists and the controller calls it when the
 * handler throws. It is deliberately a repository function and not an inline
 * `delete`, because the pairing is the invariant — see AC4 in
 * `test/endpoint/webhooks/stripe.test.ts`.
 */

/**
 * Claim this event id for this caller.
 *
 * `true` means the row is ours and the effects should run. `false` means
 * somebody else already has it — another process, or the same event delivered
 * twice — and the caller should acknowledge without doing anything.
 */
export async function claimWebhookEvent(id: string, type: string): Promise<boolean> {
  try {
    await prisma.webhookEvent.create({ data: { id, type } });
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/**
 * Give a claim back, because the work it was taken for did not happen.
 *
 * Called only from the failure path. `deleteMany` rather than `delete` so that
 * a claim already gone — a concurrent sweep, a rolled-back transaction —
 * cannot turn one failure into two.
 */
export async function releaseWebhookEvent(id: string): Promise<void> {
  await prisma.webhookEvent.deleteMany({ where: { id } });
}
