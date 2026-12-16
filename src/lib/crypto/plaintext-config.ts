import { ValidationError } from "../../utils/app-error.js";

/**
 * A plaintext settings blob is not a place to keep a secret (#906).
 *
 * Three models store an operator-supplied JSON blob **in the clear** beside a
 * second blob that goes through {@link ./secret-box.js | secret-box} and is
 * masked on every read: `ShippingCarrier`, `PaymentMethod` and
 * `AutomationProvider`. Neither half is wrong about itself. What was missing is
 * anything that says **which of the two a new key belongs in** — so the next
 * integration puts an API key in the readable one, the admin list returns it to
 * every operator who can open the page, and nothing anywhere reports it.
 *
 * That is not hypothetical: it is what `settings: { apiKey: … }` did, and the
 * scenario that pinned the behaviour had `shown-in-full` as its fixture value.
 *
 * ## The rule
 *
 * A key whose NAME reads as a credential may not be stored in the plaintext
 * half. The refusal is a `422` naming every offending path at once, because an
 * operator moving a config across from a vendor's documentation has all of them
 * in front of them and should not discover them one request at a time.
 *
 * The matcher is on the name, not the value, and it is deliberately blunt: a
 * value-shaped heuristic ("this looks like base64") cannot tell a token from an
 * opaque account identifier, and being wrong in that direction refuses
 * legitimate configuration for a reason the operator cannot act on. A NAME is
 * something they chose and can change.
 *
 * ## It descends
 *
 * `{ "auth": { "token": "…" } }` is the same secret one level down, and a guard
 * that only reads top-level keys is one nesting away from useless — the shape
 * this repository has had to repair before. Paths are reported dotted, the way
 * the AJV handler reports them (`settings.auth.token`), so the answer names
 * something the caller can find in what they sent.
 *
 * ## What this does NOT do
 *
 * 🔴 It does not stop an operator putting a secret in a field named `region`.
 * Nothing on this side of the wire can: the value is opaque and the name is the
 * only signal. What the rule buys is that the **obvious** mistake — the one that
 * happens because a vendor's docs call it `apiKey` — is refused with an answer
 * saying where it belongs, instead of being stored and served back.
 */

/**
 * The words that make a key name read as a credential.
 *
 * Substring, case-insensitive, per the issue's own spelling. `apiKey`,
 * `API_KEY`, `access_token`, `clientSecret` and `password` all match.
 *
 * 🔴 It over-matches by construction — `routingKeyPrefix` and `monkeyId` would
 * be refused. That is a deliberate choice made **after** the census below, not
 * instead of it: as of 2026-09-19 no stored row and no provider in this
 * repository uses a settings key containing any of these words, so the strict
 * matcher costs nothing today, and {@link EXEMPT_KEYS} is where the first
 * genuine collision goes — with its reason, one line, visible in review.
 */
const CREDENTIAL_WORDS = ["key", "secret", "token", "password"] as const;

/**
 * Settings paths that match {@link CREDENTIAL_WORDS} and are nonetheless not
 * credentials, each with the reason it is safe to store and serve in the clear.
 *
 * **Empty, and that is the census result, not an oversight.** W8.2 enumerated
 * every settings key this repository reads — `pricePerMillionMinor`, `endpoint`,
 * `model`, `timeoutMs`, `callback_url`, `sandbox`, `region` — plus every stored
 * row in the development database (one carrier, `settings = {}`; no payment
 * methods). None matches. An entry here needs a comment saying why the value is
 * not a secret, because an exemption is how this rule stops being one.
 */
const EXEMPT_KEYS: ReadonlySet<string> = new Set<string>();

function readsAsCredential(name: string): boolean {
  const lower = name.toLowerCase();
  return CREDENTIAL_WORDS.some((word) => lower.includes(word));
}

function collect(value: unknown, path: string, into: string[]): void {
  if (value === null || typeof value !== "object") return;
  // Arrays are descended too, indexed. `{ "headers": [{ "name": "…",
  // "token": "…" }] }` is the same secret one container further down, and a
  // guard that stops at the first array is one shape away from useless.
  if (Array.isArray(value)) {
    value.forEach((item, index) => collect(item, `${path}[${index}]`, into));
    return;
  }
  for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
    const here = path === "" ? name : `${path}.${name}`;
    if (readsAsCredential(name) && !EXEMPT_KEYS.has(here)) into.push(here);
    collect(child, here, into);
  }
}

/**
 * Refuses a plaintext config blob that names a credential, listing every
 * offending path at once.
 *
 * @param settings the blob as the caller supplied it; `undefined` (the caller
 *   said nothing about it) is not judged, which is the same reading every other
 *   PATCH guard in this repository gives an absent property.
 * @param field the request property the blob arrived under, so the reported
 *   paths are the ones the caller can find in what they sent.
 */
export function assertNoCredentialShapedKeys(
  settings: Record<string, unknown> | undefined,
  field = "settings",
): void {
  if (settings === undefined) return;
  const offenders: string[] = [];
  collect(settings, field, offenders);
  if (offenders.length === 0) return;
  const fields: Record<string, string> = {};
  for (const path of offenders) fields[path] = "validation.credential_in_plaintext_settings";
  throw new ValidationError(fields, {
    messageKey: "validation.credential_in_plaintext_settings",
    params: { fields: offenders.join(", ") },
  });
}
