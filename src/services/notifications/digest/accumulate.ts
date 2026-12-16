import type { Prisma } from "../../../generated/prisma/client.js";
import {
  addWindowItem,
  openOrGetWindow,
} from "../../../repositories/notifications/digest.repository.js";

/**
 * Putting one event into a window (M51 T51.5a, #346 AC1).
 *
 * The delivery row already exists when this is called, and that is deliberate:
 * #346 AC8 asks that a digest never swallow the events inside it, so the row a
 * producer's event would have written is written whether it is sent now or in
 * an hour. What changes is only whether a job is enqueued for it.
 */

/**
 * The producer's variables, made storable.
 *
 * A round trip through JSON rather than a cast: a context carrying a `Date` or
 * an `undefined` is accepted by the type and rejected by the column, and this
 * is the only place between the producer and the database that could notice.
 */
export function toStorablePayload(context: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(context ?? {})) as Prisma.InputJsonValue;
}

export async function accumulateIntoDigest(input: {
  userId: string;
  groupKey: string;
  channelKind: string;
  locale: string;
  windowMinutes: number;
  deliveryId: string;
  eventKey: string;
  payload: unknown;
  now?: Date;
}): Promise<{ windowId: string; opened: boolean }> {
  const now = input.now ?? new Date();
  const window = await openOrGetWindow({
    userId: input.userId,
    groupKey: input.groupKey,
    channelKind: input.channelKind,
    locale: input.locale,
    // Read when the window OPENS and never revised. An event arriving late in
    // an open window does not extend it — otherwise a steady trickle keeps a
    // window open indefinitely and the digest never arrives.
    closesAt: new Date(now.getTime() + input.windowMinutes * 60_000),
  });

  await addWindowItem({
    windowId: window.id,
    deliveryId: input.deliveryId,
    eventKey: input.eventKey,
    payload: toStorablePayload(input.payload),
    occurredAt: now,
  });

  return { windowId: window.id, opened: window.createdAt.getTime() >= now.getTime() };
}
