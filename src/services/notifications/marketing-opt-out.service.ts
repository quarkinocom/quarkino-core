import { savePreferences } from "../../repositories/notifications/notification-preference.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { CHANNEL_KINDS } from "./channels/kinds.js";
import { NOTIFICATION_GROUPS, type NotificationGroupKey } from "./events/groups.js";
import { readMarketingOptOutToken } from "./marketing-opt-out.js";

/** Every group declared `marketing`, which is what the link switches off. */
function marketingGroups(): NotificationGroupKey[] {
  return (Object.keys(NOTIFICATION_GROUPS) as NotificationGroupKey[]).filter(
    (key) => NOTIFICATION_GROUPS[key].marketing === true,
  );
}

/**
 * Follow an opt-out link (#1330): switch the account's marketing off, and say
 * whether the token named an account. Idempotent: the rows are upserted to
 * the same value.
 *
 * On EVERY channel kind, not only the ones a marketing event routes to today:
 * the person said no to marketing, and a route added next year does not make
 * that a yes on the new channel.
 */
export async function optOutOfMarketing(token: string): Promise<boolean> {
  const userId = readMarketingOptOutToken(token);
  if (!userId || !(await findUserById(userId))) return false;
  await savePreferences(
    userId,
    marketingGroups().flatMap((groupKey) =>
      CHANNEL_KINDS.map((channelKind) => ({
        groupKey,
        channelKind,
        enabled: false,
        cadence: "realtime",
      })),
    ),
  );
  return true;
}
