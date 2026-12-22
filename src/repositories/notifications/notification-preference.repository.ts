import { prisma } from "../../database/prisma.js";
import type { NotificationPreference } from "../../generated/prisma/client.js";

/**
 * Reads and writes of one person's notification preferences (M51 T51.2a, #341).
 *
 * Thin by design, like its neighbours: the vocabulary check, the mandatory
 * refusal and the resolution order all live in the service, because they are
 * decisions rather than storage.
 */

/** Everything one person has decided, in one indexed scan. */
export async function listPreferencesForUser(userId: string): Promise<NotificationPreference[]> {
  return prisma.notificationPreference.findMany({
    where: { userId },
    orderBy: [{ groupKey: "asc" }, { channelKind: "asc" }],
  });
}

export interface PreferenceWrite {
  groupKey: string;
  channelKind: string;
  enabled: boolean;
  cadence: string;
}

/**
 * Apply a set of decisions.
 *
 * An upsert per row against the `(userId, groupKey, channelKind)` unique key, so
 * a repeated write is an update rather than a second, contradicting opinion —
 * and so two requests racing on one switch cannot both insert. In ONE
 * transaction: a partial write would leave somebody's preferences half-applied
 * with nothing saying which half.
 */
export async function savePreferences(
  userId: string,
  writes: readonly PreferenceWrite[],
  /** The tracking choice saved with them (F-554): both or neither. */
  trackingOptOut?: boolean,
): Promise<void> {
  if (writes.length === 0 && trackingOptOut === undefined) return;
  await prisma.$transaction([
    ...writes.map((write) =>
      prisma.notificationPreference.upsert({
        where: {
          userId_groupKey_channelKind: {
            userId,
            groupKey: write.groupKey,
            channelKind: write.channelKind,
          },
        },
        create: { userId, ...write },
        update: { enabled: write.enabled, cadence: write.cadence },
      }),
    ),
    ...(trackingOptOut === undefined
      ? []
      : [prisma.user.update({ where: { id: userId }, data: { trackingOptOut } })]),
  ]);
}
