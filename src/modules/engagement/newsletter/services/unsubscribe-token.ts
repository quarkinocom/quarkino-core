import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The unsubscribe token carried by an engine-sent message.
 *
 * The newsletter's own token is stored HASHED and is therefore not recoverable
 * at send time — which is correct for a credential and useless for a link we
 * must be able to mint again next month. So this one is signed rather than
 * stored: `<subscriberId>.<hmac>`, verified by recomputing the signature.
 *
 * It is stable forever (so a link in a year-old email still works), idempotent
 * (nothing is consumed), and it adds no column. The newsletter's stored token
 * is untouched and every link already in somebody's inbox keeps working — this
 * is a second FORM the same endpoint accepts, not a second mechanism for
 * deciding what unsubscribing means: `newsletter.service.ts`'s `unsubscribe`
 * reads either and withdraws the consent on one path (#1321). The
 * `unsubscribeBySubscriberId` that sat here for it had no caller, and a
 * second function deciding what unsubscribing means is what this must not be,
 * so it is gone rather than wired in.
 */
const TOKEN_PURPOSE = "notification-unsubscribe:v1:";

function signSubscriberId(subscriberId: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) {
    throw new Error("ENCRYPTION_KEY is not set — cannot sign an unsubscribe link.");
  }
  return createHmac("sha256", Buffer.from(key, "base64"))
    .update(TOKEN_PURPOSE + subscriberId)
    .digest("base64url");
}

export function buildUnsubscribeToken(subscriberId: string): string {
  return `${Buffer.from(subscriberId).toString("base64url")}.${signSubscriberId(subscriberId)}`;
}

/**
 * The subscriber id inside a signed token, or null.
 *
 * Compared in constant time. A signature check that short-circuits on the first
 * differing byte tells an attacker how much of a forgery was right.
 */
export function readUnsubscribeToken(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  let subscriberId: string;
  try {
    subscriberId = Buffer.from(token.slice(0, dot), "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!subscriberId) return null;

  const presented = Buffer.from(token.slice(dot + 1));
  let expected: Buffer;
  try {
    expected = Buffer.from(signSubscriberId(subscriberId));
  } catch {
    return null;
  }
  if (presented.length !== expected.length) return null;
  return timingSafeEqual(presented, expected) ? subscriberId : null;
}
