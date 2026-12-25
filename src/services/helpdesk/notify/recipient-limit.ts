import { createHmac } from "node:crypto";
import { limitsApi } from "../../../modules/kernel/public/limits.js";
import { addressHashKey } from "../../security/address-key.js";

/**
 * How many helpdesk emails one address may receive from a request nobody
 * signed (#183 D3 review): the widget's transcript and the ticket
 * acknowledgement (the guest link), counted together for the recipient,
 * across visitors, widgets and organisations. Five a day: more than a person
 * asking for their own transcripts and acknowledgements needs, and few enough
 * that the shop's mail server is no use for flooding somebody else's inbox.
 *
 * The counter is keyed by an HMAC of the normalised address under the
 * instance's address key, never the address itself, so no counter key, log
 * line or Redis dump names a recipient.
 */
export const RECIPIENT_DAILY = { limit: 5, windowSeconds: 86_400 } as const;

const CONTEXT = "helpdesk:mail-recipient:v1";

/** The keyed digest a recipient is counted under. */
export async function recipientDigest(address: string): Promise<string> {
  return createHmac("sha256", await addressHashKey())
    .update(`${CONTEXT}:${address.trim().toLowerCase()}`)
    .digest("hex");
}

/** Count one email to the address; `allowed: false` when it has had its five today. */
export async function spendRecipient(
  address: string,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const verdict = await limitsApi.hit(
    `helpdesk:mail:r:${await recipientDigest(address)}`,
    RECIPIENT_DAILY,
  );
  return { allowed: verdict.allowed, retryAfterSeconds: verdict.retryAfterSeconds };
}
