import {
  CONSENT_RECORD_KEY,
  MARKETING_CONSENT,
  type ConsentSubject,
  type MarketingConsentRecord,
  type RecordedConsent,
} from "../../modules/kernel/public/marketing-consent.js";
import { defineStrategy } from "../strategies/define.js";
import { strategyFor } from "../strategies/registry.js";

/**
 * Consent for anything that is not strictly transactional (M41 T41.4b).
 *
 * A transaction authorises telling somebody about THAT transaction. It
 * authorises nothing else, and the distinction is legal rather than editorial —
 * so `transactional` is declared per event with no default, and this module is
 * what the declaration means at send time.
 *
 * The record is a module's, asked through `kernel.notifications.consent` (M76
 * T76.2): engagement answers from its newsletter's subscribers. Where no
 * enabled module keeps one, the kernel's own answers, and nobody has
 * consented: a message that needs consent is not sent.
 */

/** The kernel's answer where no module keeps the record: nobody consents, nothing to withdraw. */
export const noConsentRecord = defineStrategy(MARKETING_CONSENT, {
  key: MARKETING_CONSENT.defaultKey,
  label: "No consent record",
  implementation: {
    consents() {
      return Promise.resolve(false);
    },
    unsubscribeUrl() {
      return Promise.resolve(undefined);
    },
    // The account keeps what it holds: there is no record to project onto it.
    mergeOnRegistration() {
      return Promise.resolve();
    },
    objected() {
      return Promise.resolve(false);
    },
    recordedFor() {
      return Promise.resolve(new Map());
    },
  },
});

/** The record composed here, or the kernel's `none`. */
function consentRecord(): MarketingConsentRecord {
  return strategyFor(MARKETING_CONSENT, CONSENT_RECORD_KEY) ?? noConsentRecord.implementation;
}

/**
 * May we send this address something that is not a receipt?
 *
 * Only an explicit opt-in says yes: in the newsletter's record, `SUBSCRIBED`,
 * and not `PENDING`, which is somebody who typed their address and never
 * confirmed — the state double opt-in exists to distinguish.
 */
export async function hasMarketingConsent(address: string): Promise<boolean> {
  return consentRecord().consents(address.trim().toLowerCase());
}

/** The link an engine-sent, non-transactional message carries, or undefined. */
/** On what a marketing message may reach somebody: their consent, or an existing custom. */
export type MarketingBasis = "consent" | "soft-opt-in";

/**
 * May a message that is not a receipt reach this address, and on what basis?
 * The one answer on the send path (#1330): `notify()` asks it, and nothing
 * else decides.
 *
 * - **Consent**: the record says yes.
 * - **The soft opt-in** (Directive 2002/58/EC Art. 13(2)): the caller vouches
 *   that this is a customer it already sold to (`existingCustomer`), the
 *   address is an account's, so it can be given a way out that needs no
 *   subscription (`marketing-opt-out.ts`), and the record does not hold an
 *   objection from it. Somebody who unsubscribed from the newsletter has said
 *   no to marketing, whatever they bought.
 * - Otherwise nobody: null.
 */
export async function marketingBasisFor(
  address: string,
  recipient: { existingCustomer: boolean; hasAccount: boolean },
): Promise<MarketingBasis | null> {
  const normalised = address.trim().toLowerCase();
  const record = consentRecord();
  if (await record.consents(normalised)) return "consent";
  if (!recipient.existingCustomer || !recipient.hasAccount) return null;
  return (await record.objected(normalised)) ? null : "soft-opt-in";
}

export async function unsubscribeUrlFor(
  address: string,
  baseUrl: string,
): Promise<string | undefined> {
  return consentRecord().unsubscribeUrl(address.trim().toLowerCase(), baseUrl);
}

/**
 * The way out as a recipient of a marketing message gets it, for a preview
 * that has no recipient (F-541). Undefined where the record mints none.
 */
export function sampleUnsubscribeUrlFor(baseUrl: string): string | undefined {
  return consentRecord().sampleUnsubscribeUrl?.(baseUrl);
}

/**
 * Merge an address's consent into the account it has just become (T41.4b AC5).
 *
 * The record is the source; the account's `marketingConsent` flag is the
 * projection of it. Setting the flag from the record rather than the other way
 * round is what stops the two answers drifting.
 */
export async function mergeConsentOnRegistration(address: string, userId: string): Promise<void> {
  await consentRecord().mergeOnRegistration(address.trim().toLowerCase(), userId);
}

/**
 * What the consent record holds for each account, by user id. Empty where no
 * enabled module keeps one: nobody has been asked, which a report says as
 * "none" for every row.
 */
export function recordedConsentFor(
  subjects: readonly ConsentSubject[],
): Promise<ReadonlyMap<string, RecordedConsent>> {
  if (subjects.length === 0) return Promise.resolve(new Map());
  return consentRecord().recordedFor(subjects);
}

/**
 * The person switched marketing on and the record holds no consent (F-240):
 * start the record's own way of asking, and say what became of it. `none` where
 * no enabled module keeps a record that can ask: the switch stays a preference,
 * and nothing is sent as marketing without a consent, as before.
 */
export async function requestMarketingConsent(
  subject: ConsentSubject,
  baseUrl: string,
): Promise<"pending" | "none"> {
  const record = consentRecord();
  if (!record.requestConsent) return "none";
  return (await record.requestConsent(subject, baseUrl)).status;
}
