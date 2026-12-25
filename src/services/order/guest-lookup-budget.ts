import { createHmac } from "node:crypto";
import { addressHashKey } from "../security/address-key.js";
import { countAndCheck, refundCount, type CounterOptions } from "../security/degradable-counter.js";

/**
 * The guest lookup's budget per PROOF, beside the route's budget per address.
 *
 * ## Why one per address is not enough
 *
 * The two lookups (`POST /orders/lookup` by email, `POST /orders/lookup/phone`)
 * share ten tries per address per ten minutes. Someone with a phone and many
 * addresses can still walk order numbers against that one phone: the number
 * runs in sequence and the phone is printed on the parcel label. So the phone
 * carries a budget of its own, ten failed tries per hour from wherever they
 * come, and the email the same way with thirty: an email is not printed on the
 * parcel, and a buyer who mistypes the number has more room.
 *
 * A spent budget reads as "not found", which is all a storefront sees; it can
 * offer the other form, or signing in, on any "not found".
 *
 * ## The rule once it is spent
 *
 * A spent budget refuses the RIGHT pair too, with the same 404 as any miss.
 * The other rule would change nothing: wrong pairs are already refused, so a
 * budget that still lets the right pair through stops no one. The cost falls
 * on the buyer whose phone is being tried, who waits out the hour or looks the
 * order up by its email, which has a budget of its own; the route says so.
 *
 * ## What is counted
 *
 * Failures only. Every try takes a hit before the order is read, and a try
 * that matched gives it back (`refundCount`), so a right pair costs nothing
 * and tries arriving together cannot pass the limit. A phone that has no
 * lookup form (fewer than six digits) can match nothing and is not counted.
 *
 * ## What is stored
 *
 * Not the phone or the email. The key is an HMAC of its normalised form keyed
 * with the instance's own secret (`address_hash_key`, the abuse-control key the
 * address blocks use, under a context of its own), so the same phone written
 * with `00`, spaces or Persian digits spends one budget, and a key read out of
 * Redis says nothing outside this deployment.
 *
 * ## When Redis is down
 *
 * The counter falls back to each instance's own window (D47.2) rather than
 * refusing every guest lookup in the shop: bounded per instance, and the
 * per-address limit still applies.
 */

/** Failed tries one phone may spend in a window. */
export const GUEST_LOOKUP_FAILURES_PER_PHONE = 10;

/** Failed tries one email may spend in a window. */
export const GUEST_LOOKUP_FAILURES_PER_EMAIL = 30;

/** The window, in seconds: an hour. */
export const GUEST_LOOKUP_WINDOW_SECONDS = 60 * 60;

/** Where the budgets live in Redis; a test clears them by this prefix. */
export const GUEST_LOOKUP_BUDGET_PREFIX = "orders:lookup:proof:";

/** Domain separation, so this HMAC can never be confused with another use of the key. */
const HASH_CONTEXT = "orders:guest-lookup-proof:v1";

const optionsFor = (kind: GuestLookupProofKey["kind"]): CounterOptions => ({
  limit: kind === "phone" ? GUEST_LOOKUP_FAILURES_PER_PHONE : GUEST_LOOKUP_FAILURES_PER_EMAIL,
  windowSeconds: GUEST_LOOKUP_WINDOW_SECONDS,
  expectedInstances: 1,
  failClosed: false,
});

/** The proof, already in the form it is compared in. */
export type GuestLookupProofKey = { kind: "phone" | "email"; normalised: string };

async function budgetKey(proof: GuestLookupProofKey): Promise<string> {
  const digest = createHmac("sha256", await addressHashKey())
    .update(`${HASH_CONTEXT}:${proof.kind}:${proof.normalised}`)
    .digest("hex");
  return `${GUEST_LOOKUP_BUDGET_PREFIX}${proof.kind}:${digest}`;
}

/**
 * Run one lookup against the proof's budget.
 *
 * `attempt` resolves to whether the pair matched. A spent budget answers false
 * without running it, so the caller refuses exactly as it refuses a miss; a
 * match gives its hit back.
 */
export async function withinGuestLookupBudget(
  proof: GuestLookupProofKey,
  attempt: () => Promise<boolean>,
): Promise<boolean> {
  const key = await budgetKey(proof);
  const verdict = await countAndCheck(key, optionsFor(proof.kind));
  if (!verdict.allowed) return false;
  const matched = await attempt();
  if (matched) await refundCount(key);
  return matched;
}
