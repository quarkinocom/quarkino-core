import { logger } from "../../lib/logger.js";
import { linkAnonymousDeliveriesToUser } from "../../repositories/notifications/notification.repository.js";
import { mergeConsentOnRegistration } from "./consent.js";
import { addressProved } from "../auth/account-points.js";

/**
 * Attaching a guest's history to the account they have just proved (M41 T41.4c).
 *
 * A guest who bought without registering, and who later creates an account with
 * the same address, should find their history rather than start empty. The
 * newsletter already does this — `NewsletterSubscriber.userId` is backfilled —
 * and this is the same idea for the messages that were sent to them.
 *
 * ## The whole design is the word VERIFIED
 *
 * Linking on an address somebody merely TYPED lets anybody claim another
 * person's order history by registering with their email. So this is called
 * only at the moment an address is proved — the confirm link (a changed
 * address's included, #341), a sign-in code sent to it, Google vouching for it (F-263) — and it takes the address from the
 * record that proved it rather than from a request.
 *
 * ## It is idempotent by construction
 *
 * The update matches only rows that are still anonymous and still unlinked, so
 * a second run matches nothing. There is no "have I done this already" flag to
 * get out of step.
 */
export async function linkVerifiedAddressHistory(
  userId: string,
  verifiedAddress: string,
): Promise<{ deliveries: number }> {
  const address = verifiedAddress.trim().toLowerCase();
  if (!address) return { deliveries: 0 };

  try {
    const linked = await linkAnonymousDeliveriesToUser(address, userId);
    // Consent travels with the history: an address that agreed to marketing as
    // a guest has agreed as an account holder, and two records of one decision
    // is how they start disagreeing.
    await mergeConsentOnRegistration(address, userId);
    // And whatever the composed modules keep for a guest by this address: the
    // orders placed with it (F-262, F-263). One call, so every door that proves
    // an address attaches the same things.
    await addressProved({ userId, address });
    return { deliveries: linked.count };
  } catch (err) {
    // Best-effort, like the notification path it belongs to: failing somebody's
    // email verification because a backfill did not run would trade a missing
    // history for a locked-out account.
    logger.error({ err, userId }, "linking a verified address's notification history failed");
    return { deliveries: 0 };
  }
}
