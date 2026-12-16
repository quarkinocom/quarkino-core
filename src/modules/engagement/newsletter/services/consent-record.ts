import { createHmac, timingSafeEqual } from "node:crypto";
import { CONSENT_RECORD_KEY, MARKETING_CONSENT } from "../../../kernel/public/marketing-consent.js";
import { defineStrategy } from "../../../../services/strategies/define.js";
import {
  findNewsletterSubscriberByEmail,
  findNewsletterSubscribersFor,
} from "../repositories/newsletter-subscriber.repository.js";
import { setMarketingConsent } from "../../../../repositories/user/user.repository.js";

/**
 * The newsletter as the record of consent to marketing (M41 T41.4b; the
 * kernel's `kernel.notifications.consent` since M76 T76.2).
 *
 * The consent record is the newsletter's, not a second one. `NewsletterSubscriber`
 * already models it properly — a status, a source, a confirmation token with an
 * expiry, a durable unsubscribe token that is not cleared on use, and a `userId`
 * backfilled when the address later becomes an account. Reinventing that beside
 * it would be two records of one fact, disagreeing the first time either is used.
 */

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

/** The newsletter's subscribers, answering the kernel's consent question. */
export const newsletterConsentRecord = defineStrategy(MARKETING_CONSENT, {
  key: CONSENT_RECORD_KEY,
  label: "Newsletter subscribers",
  implementation: {
    /**
     * Only an explicit `SUBSCRIBED` says yes. `PENDING` is somebody who typed
     * their address and never confirmed, which is precisely the state double
     * opt-in exists to distinguish; treating it as consent would make the
     * confirmation step decorative.
     */
    async consents(address) {
      const subscriber = await findNewsletterSubscriberByEmail(address);
      return subscriber?.consentStatus === "SUBSCRIBED";
    },
    async unsubscribeUrl(address, baseUrl) {
      const subscriber = await findNewsletterSubscriberByEmail(address);
      if (!subscriber) return undefined;
      return `${baseUrl}/newsletter/unsubscribe/${buildUnsubscribeToken(subscriber.id)}`;
    },
    async mergeOnRegistration(address, userId) {
      const subscriber = await findNewsletterSubscriberByEmail(address);
      if (!subscriber) return;
      await setMarketingConsent(userId, subscriber.consentStatus === "SUBSCRIBED");
    },
    /** Unsubscribing is the objection. A pending row is nobody's answer yet. */
    async objected(address) {
      const subscriber = await findNewsletterSubscriberByEmail(address);
      return subscriber?.consentStatus === "UNSUBSCRIBED";
    },
    /**
     * The row linked to the account where there is one, else the row of its
     * address: a subscriber who signed up before registering is linked on
     * registration, and one who never was is still the same person.
     */
    async recordedFor(subjects) {
      const rows = await findNewsletterSubscribersFor(
        subjects.map((subject) => subject.userId),
        subjects.map((subject) => subject.email),
      );
      const byUser = new Map(rows.filter((row) => row.userId).map((row) => [row.userId!, row]));
      const byEmail = new Map(rows.map((row) => [row.email, row]));
      const recorded = new Map<string, { status: string; source: string }>();
      for (const subject of subjects) {
        const row = byUser.get(subject.userId) ?? byEmail.get(subject.email);
        if (row) recorded.set(subject.userId, { status: row.consentStatus, source: row.source });
      }
      return recorded;
    },
  },
});
