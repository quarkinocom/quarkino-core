import { prisma } from "../../../database/prisma.js";
import { resolveSettingValue } from "../../settings/setting-resolution.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";

export { applyTracking, extractTrackableLinks } from "./rewrite.js";
export { clickToken, openToken, readClickToken, readOpenToken } from "./tokens.js";

/**
 * Open and click tracking, and the four things it owes (M51 T51.4c, D51.3).
 *
 * The owner chose it over the narrower delivery-only option knowing the cost.
 * The cost is that an open is a record of a person's behaviour, so:
 *
 *  1. it is **personal data** — classified, exported, erased with the account;
 *  2. its retention window is **shorter** than the message's own, because the
 *     aggregate has lasting value and the per-person event does not;
 *  3. a recipient can be **excluded**, and exclusion means no pixel and
 *     unrewritten links rather than a report that quietly omits them;
 *  4. the click redirector resolves **only** to a destination stored with the
 *     message, which is a property of its shape rather than of a check.
 */

/**
 * The absolute base the tracking links are built on.
 *
 * A setting, and **absent means tracking is off**. That default is deliberate:
 * an instance that has not been told its own public address cannot mint a link
 * anybody could follow, and minting a broken one into every email is worse than
 * sending an untracked message.
 */
export const TRACKING_BASE_URL_KEY = "notifications_tracking_base_url";

export async function trackingBaseUrl(): Promise<string | null> {
  const row = await resolveSettingValue(TRACKING_BASE_URL_KEY);
  const value = typeof row === "string" ? row.trim() : "";
  if (!/^https?:\/\//i.test(value)) return null;
  return value.replace(/\/+$/, "");
}

/**
 * May this recipient's message be tracked? (D51.3.3)
 *
 * Anonymous recipients — anybody with no account — are never tracked. There is
 * nobody to hold the preference and nobody to withdraw it, and tracking a
 * person who has no way to object is the case with no defence.
 */
export function mayTrack(recipient: { userId?: string | null; trackingOptOut?: boolean }): boolean {
  if (!recipient.userId) return false;
  return recipient.trackingOptOut !== true;
}

export type TrackingKind = "open" | "click";

/**
 * Record one tracking event, at most once per (delivery, kind, link).
 *
 * Idempotent by unique constraint and caught violation, not by check-then-
 * insert: a pixel is fetched by every proxy and preview pane in the chain,
 * often simultaneously, which is exactly the concurrency a prior SELECT loses
 * to. The FIRST observation is the one kept — a later fetch does not move the
 * timestamp, because the interesting fact is when somebody read the message and
 * not when their mail server last re-fetched an image.
 */
export async function recordTrackingEvent(
  deliveryId: string,
  kind: TrackingKind,
  linkRef = "",
): Promise<void> {
  try {
    await prisma.notificationTrackingEvent.create({ data: { deliveryId, kind, linkRef } });
  } catch (err) {
    // P2002: already recorded. P2003: the delivery is gone — retention caught
    // up with it while the message sat in somebody's inbox, which is the system
    // working and not an error to raise.
    if (isUniqueViolation(err)) return;
    if ((err as { code?: unknown } | null)?.code === "P2003") return;
    throw err;
  }
}

/** The destination a click token names, read from the row the SEND wrote. */
export async function storedDestination(
  deliveryId: string,
  linkIndex: number,
): Promise<string | null> {
  const delivery = await prisma.notificationDelivery.findUnique({
    where: { id: deliveryId },
    select: { trackedLinks: true },
  });
  return delivery?.trackedLinks[linkIndex] ?? null;
}
