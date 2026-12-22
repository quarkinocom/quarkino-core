import { defineStrategySlot } from "../../../services/strategies/define.js";

/**
 * Consent to messages that are not receipts, as a module keeps its record
 * (M76 T76.2). Part of the kernel's public entry: a module implements
 * `MarketingConsentRecord` from these types alone, as engagement does with its
 * newsletter's subscribers.
 *
 * The notification engine asks the question at send time (M41 T41.4b): a
 * transaction authorises telling somebody about THAT transaction and nothing
 * else, so a message declared non-transactional needs the recipient's consent,
 * and carries the link that withdraws it. The kernel does not keep that
 * record: the newsletter already models it, with a double opt-in behind it,
 * and a second record of one fact would disagree the first time either is
 * used.
 */
/** An account asked about: the record may hold it by id, or only by the address it had before it was one. */
export interface ConsentSubject {
  readonly userId: string;
  /** As stored, lower case. */
  readonly email: string;
}

/** What the record holds for one account, in the record's own words. */
export interface RecordedConsent {
  /** The state the record is in: for the newsletter, `PENDING`, `SUBSCRIBED` or `UNSUBSCRIBED`. */
  readonly status: string;
  /** Where the consent was given: a form, a checkout, an import. */
  readonly source: string;
}

export interface MarketingConsentRecord {
  /** Has this address said yes to messages that are not receipts? An address is compared as stored, lower case. */
  consents(address: string): Promise<boolean>;
  /**
   * The per-recipient link that withdraws the consent, under `baseUrl` (this
   * API's own address), or undefined where the record holds nothing to withdraw.
   */
  unsubscribeUrl(address: string, baseUrl: string): Promise<string | undefined>;
  /**
   * A link of the same kind `unsubscribeUrl` mints, for no one: what a preview
   * of a marketing message shows (F-541). Following it withdraws nothing.
   * Optional: a record without one leaves the preview with the operator's own
   * account-level way out.
   */
  sampleUnsubscribeUrl?(baseUrl: string): string | undefined;
  /** Project an address's consent onto the account it has just become (T41.4b AC5). */
  mergeOnRegistration(address: string, userId: string): Promise<void>;
  /**
   * Has this address said NO: unsubscribed, or refused when asked? Not the
   * opposite of `consents`, which is also false for an address nobody has
   * asked. A previous customer may be written to without having consented (the
   * soft opt-in), and never after having objected (#1330).
   */
  objected(address: string): Promise<boolean>;
  /**
   * What the record holds for each of `subjects`, by `userId`; an account it
   * holds nothing for is absent. One read for the whole list: a report over a
   * page of accounts asks once (#1310).
   */
  recordedFor(subjects: readonly ConsentSubject[]): Promise<ReadonlyMap<string, RecordedConsent>>;
  /**
   * The person asks to be on the list (F-240): start the record's own way of
   * asking, which for the newsletter is the double opt-in, the confirmation
   * mail subscribing sends. The consent exists only once the person has
   * answered it, so this never reports `subscribed` for an account that has not
   * proved the address to the record. Optional: a record that cannot ask on its
   * own, or a fork's older one, leaves the person's switch a preference only.
   */
  requestConsent?(subject: ConsentSubject, baseUrl: string): Promise<{ status: "pending" }>;
}

/**
 * The key a unit keeping the record contributes it under. One key, so one
 * record: a second unit contributing under it is refused where the two
 * compose, since two records of one consent would answer differently.
 */
export const CONSENT_RECORD_KEY = "record";

/**
 * Who keeps the consent record: the kernel's `none` where no enabled module
 * contributes one, which answers "no" to everybody, so a message that needs
 * consent is not sent (it fails closed), and has no link to mint.
 */
export const MARKETING_CONSENT = defineStrategySlot<MarketingConsentRecord>({
  id: "kernel.notifications.consent",
  since: "1.0.0",
  contractTest: "test/contract/kernel-points.test.ts",
  description:
    "The record of consent to messages that are not receipts. Without one, nobody has consented.",
  defaultKey: "none",
  implements: (candidate) => {
    const record = candidate as Partial<MarketingConsentRecord> | null;
    return (
      typeof record?.consents === "function" &&
      typeof record.unsubscribeUrl === "function" &&
      typeof record.mergeOnRegistration === "function" &&
      typeof record.objected === "function" &&
      typeof record.recordedFor === "function"
    );
  },
});
