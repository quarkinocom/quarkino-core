import { notificationFailures } from "../../repositories/dashboard/dashboard-ops.repository.js";
import { defineNavBadge } from "./define.js";

/**
 * The sidebar's badges (M21 T21.1). Each is a bounded, index-backed COUNT
 * reusing the M19 dashboard aggregates — nothing new to maintain. Resolution is
 * fail-soft in the service (a throw omits the badge), so these stay simple. A
 * count only ever runs for an item the acting admin already passed the
 * capability filter for, so a badge can't leak a count the admin isn't allowed
 * to see.
 *
 * A badge is its item's unit's (M76 T76.2): this file holds the kernel's, and a
 * module's stands beside its group (`commerce.nav.ts`, `engagement.nav.ts`).
 */

/** "Recent" window for the notification-failure badge. */
const FAILURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Short cache lifetime for a resolved badge (seconds). */
export const NAV_BADGE_TTL_SECONDS = 30;

/**
 * Dead-lettered notification deliveries in the last week. A delivery carries no
 * organisation, so the count is the instance's and is shown to whoever the
 * delivery log answers: an operator acting for one organisation is refused
 * there, and has no badge here.
 */
export const failedNotificationsBadge = defineNavBadge({
  key: "notifications.failed",
  instanceOnly: "notifications.list",
  count: () => {
    const until = new Date();
    return notificationFailures(new Date(until.getTime() - FAILURE_WINDOW_MS), until);
  },
});
