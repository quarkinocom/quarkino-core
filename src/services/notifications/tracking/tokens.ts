import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The token an open pixel and a click link carry (M51 T51.4c, D51.3.5).
 *
 * Signed rather than stored, exactly as the newsletter's unsubscribe token is
 * (`consent-record.ts`) and for the same reasons: it costs no column, it is
 * stable for as long as the message exists in somebody's inbox, and it
 * consumes nothing so a second fetch behaves like the first.
 *
 * 🔒 What it identifies is a DELIVERY and a link INDEX — never a person and
 * never a URL. That is the whole of the open-redirect defence: the redirector
 * has nowhere to read a destination from except the row the send wrote, so
 * there is no caller-supplied target to validate and no validator to get wrong.
 * Asserted in `test/integration/notification-tracking.test.ts`.
 *
 * Not enumerable: the payload is a cuid and the signature is HMAC-SHA256 over
 * it under `ENCRYPTION_KEY`, compared in constant time.
 */

const OPEN_PURPOSE = "notification-track-open:v1:";
const CLICK_PURPOSE = "notification-track-click:v1:";

function sign(purpose: string, payload: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) {
    throw new Error("ENCRYPTION_KEY is not set — cannot sign a notification tracking link.");
  }
  return createHmac("sha256", Buffer.from(key, "base64"))
    .update(purpose + payload)
    .digest("base64url");
}

/** Constant-time comparison, so a signature cannot be discovered a byte at a time. */
function signatureMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function openToken(deliveryId: string): string {
  return `${deliveryId}.${sign(OPEN_PURPOSE, deliveryId)}`;
}

export function clickToken(deliveryId: string, linkIndex: number): string {
  const payload = `${deliveryId}:${linkIndex}`;
  return `${deliveryId}.${linkIndex}.${sign(CLICK_PURPOSE, payload)}`;
}

/** The delivery an open token names, or null. Never throws on malformed input. */
export function readOpenToken(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const deliveryId = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  try {
    return signatureMatches(sign(OPEN_PURPOSE, deliveryId), signature) ? deliveryId : null;
  } catch {
    return null;
  }
}

/** The delivery and link index a click token names, or null. */
export function readClickToken(token: string): { deliveryId: string; linkIndex: number } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [deliveryId, rawIndex, signature] = parts as [string, string, string];
  // Exactly ONE spelling per index. `Number()` would accept "1e3", " 1" and
  // "0x1"; `/^\d+$/` would still accept "00". Each of those indexes the same
  // array under a different token text, and a signed token with several valid
  // spellings is one that survives any check keyed on its text — a replay
  // ledger, a rate limiter, a "seen this token" cache. The canonical form is
  // the only form.
  //
  // Asserted in `notification-tracking.test.ts` ("sends an index that is not
  // plain decimal digits nowhere"), which is what caught "00".
  if (!/^(0|[1-9]\d*)$/.test(rawIndex)) return null;
  const linkIndex = Number.parseInt(rawIndex, 10);
  try {
    return signatureMatches(sign(CLICK_PURPOSE, `${deliveryId}:${linkIndex}`), signature)
      ? { deliveryId, linkIndex }
      : null;
  } catch {
    return null;
  }
}
