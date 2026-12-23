/**
 * The names the real-time layer uses (M81 T81.2): a topic, a cursor, and the
 * Redis keys of a topic's log.
 *
 * Redis keys carry no per-instance prefix anywhere in this code base (an
 * instance is isolated by its `REDIS_URL`), and these follow that. A Redis
 * Cluster would need a topic's keys in one slot: the builders below are the one
 * place a hash tag would be added.
 */

const TOPIC_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface ParsedTopic {
  readonly kind: string;
  readonly id: string;
}

/** `<kind>:<id>`, or null for an id outside the pattern. */
export function formatTopic(kind: string, id: string): string | null {
  return TOPIC_ID.test(id) ? `${kind}:${id}` : null;
}

/** The kind and the id of a topic's name, or null where it is not one. */
export function parseTopic(topic: unknown): ParsedTopic | null {
  if (typeof topic !== "string" || topic.length > 160) return null;
  const at = topic.lastIndexOf(":");
  if (at <= 0) return null;
  const id = topic.slice(at + 1);
  return TOPIC_ID.test(id) ? { kind: topic.slice(0, at), id } : null;
}

export const logKey = (topic: string): string => `rt:log:${topic}`;
export const metaKey = (topic: string): string => `rt:meta:${topic}`;
export const stopKey = (topic: string): string => `rt:stop:${topic}`;
export const wakeChannel = (topic: string): string => `rt:wake:${topic}`;
export const WAKE_PREFIX = "rt:wake:";
/**
 * A live kind's channel (#181 B4): it carries the event itself, since there is
 * no log to read it from. A wake channel carries nothing.
 */
export const liveChannel = (topic: string): string => `rt:live:${topic}`;
export const LIVE_PREFIX = "rt:live:";
/** What a wake says when it is a request to stop and not a new event. */
export const WAKE_STOP = "stop";

/** Where a reader is in one topic: the log's epoch, and the last offset it has. */
export interface Cursor {
  readonly epoch: string;
  readonly offset: number;
}

/** The cursor of a reader who has read nothing of a log that may not exist yet. */
export const START: Cursor = Object.freeze({ epoch: "", offset: 0 });

export const formatCursor = (cursor: Cursor): string => `${cursor.epoch}:${cursor.offset}`;

/** `<epoch>:<offset>`, or null where it is not one. A null or empty cursor is the start. */
export function parseCursor(cursor: string | null | undefined): Cursor | null {
  if (cursor === null || cursor === undefined || cursor === "") return START;
  const match = /^([A-Za-z0-9]{0,32}):(\d{1,15})$/.exec(cursor);
  return match ? { epoch: match[1]!, offset: Number(match[2]) } : null;
}
