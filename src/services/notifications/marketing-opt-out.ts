import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * An account's one-click way out of marketing messages (#1330).
 *
 * A previous customer may be sent a marketing reminder without having
 * subscribed to anything (the soft opt-in, Directive 2002/58/EC Art. 13(2)),
 * provided every such message lets them object, free of charge and easily. The
 * newsletter's unsubscribe link cannot be that: it names a subscriber, and
 * these people have no subscriber row.
 *
 * So the link names the ACCOUNT, and following it switches the account's
 * marketing groups off on every channel: the same rows the preference screen
 * writes, which the send path already reads before it asks about consent
 * (`deliveryDecisionFor`). Nothing new is stored, and the objection is visible
 * and reversible where the person manages their notifications.
 *
 * The token is signed rather than stored, like the tracking tokens and the
 * newsletter's signed form (`tracking/tokens.ts`): it costs no column, works
 * for as long as the message sits in an inbox, and consumes nothing, so a
 * second click behaves like the first.
 *
 * This file is the token and the link, which the send path mints. What
 * following the link does is `marketing-opt-out.service.ts`: it reads and
 * writes the account, and the send path must not import that.
 */

const PURPOSE = "notification-marketing-opt-out:v1:";

function sign(userId: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error("ENCRYPTION_KEY is not set — cannot sign an opt-out link.");
  return createHmac("sha256", Buffer.from(key, "base64"))
    .update(PURPOSE + userId)
    .digest("base64url");
}

export function marketingOptOutToken(userId: string): string {
  return `${Buffer.from(userId).toString("base64url")}.${sign(userId)}`;
}

/** The account a token names, or null. Compared in constant time. */
export function readMarketingOptOutToken(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const userId = Buffer.from(token.slice(0, dot), "base64url").toString("utf8");
  if (!userId) return null;
  let expected: Buffer;
  try {
    expected = Buffer.from(sign(userId));
  } catch {
    return null;
  }
  const presented = Buffer.from(token.slice(dot + 1));
  return presented.length === expected.length && timingSafeEqual(presented, expected)
    ? userId
    : null;
}

/** The link a soft opt-in message carries, under `baseUrl` (this API's own address). */
export function marketingOptOutUrl(userId: string, baseUrl: string): string {
  return `${baseUrl}/notifications/opt-out/${marketingOptOutToken(userId)}`;
}
