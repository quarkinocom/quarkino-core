import { CONSENT_RECORD_KEY, MARKETING_CONSENT } from "../../../kernel/public/marketing-consent.js";
import { defineStrategy } from "../../../../services/strategies/define.js";
import {
  findNewsletterSubscriberByEmail,
  findNewsletterSubscribersFor,
} from "../repositories/newsletter-subscriber.repository.js";
import { setMarketingConsent } from "../../../../repositories/user/user.repository.js";
import { buildUnsubscribeToken } from "./unsubscribe-token.js";
import { subscribe } from "./newsletter.service.js";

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
    /** The link's shape with a token that names nobody: it signs a subscriber id no row has. */
    sampleUnsubscribeUrl(baseUrl) {
      return `${baseUrl}/newsletter/unsubscribe/${buildUnsubscribeToken("sample")}`;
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
     * The person switched marketing on without ever having consented (F-240):
     * the same double opt-in subscribing starts, and no more than that. No
     * requester is passed, so the address is asked to prove itself even though
     * its owner is the one asking: the switch is a decision, the consent is the
     * confirmation.
     */
    async requestConsent(subject, baseUrl) {
      await subscribe({ email: subject.email, confirmBaseUrl: baseUrl });
      return { status: "pending" };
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
