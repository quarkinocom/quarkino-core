import { formatCursor, parseCursor, parseTopic, type Cursor } from "./keys.js";

/**
 * A connection's cursor (M81 T81.3): where the reader is in every topic it
 * subscribed to, as one string.
 *
 * An SSE event's `id` is this, so the one `Last-Event-ID` a browser sends back
 * by itself resumes several topics. It is base64url JSON of `{ topic:
 * "<epoch>:<offset>" }`: opaque to a client, and nothing in it is trusted. A
 * topic it names is authorised again on the way in, and an offset nobody was
 * ever given only earns the reader a reset.
 */

/** No more topics than a connection may hold, each no longer than a topic's name. */
const MAX_ENCODED = 8_192;

export function encodeConnectionCursor(cursors: ReadonlyMap<string, Cursor>): string {
  const plain: Record<string, string> = {};
  for (const [topic, cursor] of cursors) plain[topic] = formatCursor(cursor);
  return Buffer.from(JSON.stringify(plain), "utf8").toString("base64url");
}

/** The cursors a client handed back, or null where the string is not one this layer made. */
export function decodeConnectionCursor(encoded: string): Map<string, Cursor> | null {
  if (encoded.length > MAX_ENCODED || !/^[A-Za-z0-9_-]*$/.test(encoded)) return null;
  let plain: unknown;
  try {
    plain = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (plain === null || typeof plain !== "object" || Array.isArray(plain)) return null;
  const cursors = new Map<string, Cursor>();
  for (const [topic, value] of Object.entries(plain)) {
    const cursor = typeof value === "string" ? parseCursor(value) : null;
    if (!parseTopic(topic) || !cursor) return null;
    cursors.set(topic, cursor);
  }
  return cursors;
}
