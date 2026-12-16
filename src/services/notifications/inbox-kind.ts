import { realtimeApi } from "../realtime/api.js";
import { defineStreamKind } from "../realtime/define.js";

/**
 * The inbox, live (M22 T22.5; on the real-time layer since M81 T81.5).
 *
 * A notification written to a person's inbox is said on their topic of
 * `kernel.inbox`, and marking rows read is said there too, so a second device
 * drops its badge. The REST feed stays the truth, as it always was: the stream
 * keeps a day at most and is a hot cache (D81.1), so every publish here is
 * best effort and a failed one never fails the action that caused it.
 *
 * ## What this file was
 *
 * A Redis pub/sub bridge, with a connection **per open socket** and nothing to
 * resume from: a notification sent while a person was between two pages was
 * never shown live. The first is D81.1's finding, the second is what a log
 * with a cursor is for. Both are the layer's now; what is left is the kind and
 * the two things said on it, here, and the old route as an adapter over them
 * (`inbox-stream.ts`).
 *
 * It survived M41 T41.3b, when the second WRITER of `user_notifications` was
 * retired, because it is not a writer: it carries a row that has already been
 * written, and the inbox PROVIDER publishes here, so the row and its live copy
 * come from one place.
 */

/** What a value of a row's `data` may be: an id or a flag, and the inbox provider keeps no other. */
const DATA_VALUE = {
  anyOf: [
    { type: "string", maxLength: 200 },
    { type: "number" },
    { type: "boolean" },
    { type: "null" },
  ],
} as const;

export const INBOX_STREAM = defineStreamKind({
  key: "kernel.inbox",
  since: "2.0.0",
  description:
    "A person's in-app notifications as they arrive, and which of them were marked read. The " +
    "topic's id is the person's.",
  audience: { type: "owner" },
  events: {
    // The row as `GET /me/notifications` lists it.
    notification: {
      type: "object",
      additionalProperties: false,
      required: ["id", "kind", "title", "createdAt"],
      properties: {
        id: { type: "string", maxLength: 64 },
        kind: { type: "string", maxLength: 160 },
        title: { type: "string", maxLength: 1000 },
        body: { anyOf: [{ type: "string", maxLength: 12000 }, { type: "null" }] },
        data: {
          anyOf: [
            { type: "object", maxProperties: 64, additionalProperties: DATA_VALUE },
            { type: "null" },
          ],
        },
        read: { type: "boolean" },
        createdAt: { type: "string", maxLength: 40 },
      },
    },
    // Rows marked read: these, or with `all` every row there was.
    read: {
      type: "object",
      additionalProperties: false,
      required: ["all"],
      properties: {
        all: { type: "boolean" },
        ids: { type: "array", maxItems: 100, items: { type: "string", maxLength: 64 } },
      },
    },
  },
  terminal: [],
  // A day, the most a kind may keep: who was away longer reads the feed.
  retention: { maxEvents: 200, ttlSeconds: 86_400 },
  // Nothing is lost by it: the reader comes back with its cursor.
  slowConsumer: "disconnect",
});

/** A person's inbox topic, or null for an id that is no topic's. */
export function inboxTopic(userId: string): string | null {
  try {
    return realtimeApi.topic(INBOX_STREAM, userId);
  } catch {
    return null;
  }
}

async function say(userId: string, name: string, data: unknown): Promise<void> {
  const topic = inboxTopic(userId);
  if (!topic) return;
  try {
    await realtimeApi.publish(topic, { name, data });
  } catch {
    // Best effort: a row the stream cannot carry (a body past its bound) is
    // still in the feed, and a failed publish never fails the action.
  }
}

/** Say a notification on the person's topic (best-effort). */
export function publishUserNotification(userId: string, payload: unknown): Promise<void> {
  return say(userId, "notification", payload);
}

const READ_IDS_PER_EVENT = 100;

/** Say that rows were marked read: these ids, or with none every row (best-effort). */
export async function publishNotificationsRead(userId: string, ids?: string[]): Promise<void> {
  const named = (ids ?? []).filter((id) => typeof id === "string" && id.length <= 64);
  if (named.length === 0) {
    // As the write reads it: no id named is every row.
    if (!ids || ids.length === 0) await say(userId, "read", { all: true });
    return;
  }
  for (let at = 0; at < named.length; at += READ_IDS_PER_EVENT) {
    await say(userId, "read", { all: false, ids: named.slice(at, at + READ_IDS_PER_EVENT) });
  }
}
