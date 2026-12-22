import { decryptSecret, isSecretEnvelope } from "../../lib/crypto/secret-box.js";
import { logger } from "../../lib/logger.js";

/**
 * The setting rows whose VALUE is credential material (#810, #811).
 *
 * `ensureDbSecret` stores a per-instance secret as an ordinary `Setting`: TEXT,
 * `isPublic: false`, secret-box envelope in the `value` column — and nothing
 * else. Nothing about the row distinguishes it from a site title, so the read,
 * the write and the audit all treat it as one. That is the root of #810 (an
 * admin publishes it to anonymous callers) and of #811 (an admin edits it in a
 * form and leaves it undecryptable).
 *
 * This is the marking those two are missing. It is an explicit registry rather
 * than a rule over the key's NAME, because a name rule does not survive contact
 * with this registry: `revalidate_allow_private_network` is a boolean, `private_pickup` is a
 * shipping option — and `content_preview_secret`, which IS one, shares no
 * morpheme with `security_captcha_secret`, which also is. Seven keys match a
 * credential-shaped name; two of them are credentials.
 */

export interface SecretSettingSpec {
  key: string;
  label: string;
  group: string;
}

/**
 * Secrets the instance mints for ITSELF on first bring-up — generate-if-absent,
 * stored encrypted, never overwritten. The white-label rule: a fresh instance
 * provisions its own with zero human step, and two instances never share one.
 */
export const PROVISIONED_SECRETS = [
  {
    key: "content_preview_secret",
    label: "Content preview secret (auto-generated)",
    group: "frontend",
  },
  {
    key: "revalidate_webhook_secret",
    label: "Revalidation webhook secret (auto-generated)",
    group: "frontend",
  },
  {
    // The HMAC key of every stored IP-address hash (#1277) — its own, so
    // rotating the session key no longer lifts address blocks.
    key: "address_hash_key",
    label: "IP-address hashing key (auto-generated)",
    group: "security",
  },
  {
    // The HMAC key of every signed link to a private file (#158 E): its own,
    // so rotating it ends every link in flight and nothing else.
    key: "media_link_key",
    label: "Private file link signing key (auto-generated)",
    group: "media",
  },
] as const satisfies readonly SecretSettingSpec[];

/**
 * Credentials an OPERATOR types in, because they belong to a third party that
 * issued them — there is nothing for the instance to generate.
 *
 * Encrypted at rest like the provisioned ones (#1108). They were stored as
 * pasted, and a key issued by somebody ELSE is the one that cannot simply be
 * regenerated when a `pg_dump`, a backup or a replica leaves the building: it
 * has to be rotated at the provider. Two things differ from the provisioned
 * set, and both are the operator's: the value may be CLEARED (an empty CAPTCHA
 * secret means "no CAPTCHA"), and a row written before #1108 still holds the
 * bare key, which {@link openOperatorSecret} reads as it is until the next
 * write encrypts it.
 */
export const OPERATOR_SECRET_KEYS: readonly string[] = [
  "security_captcha_secret",
  // M80 T80.13: the key a store's developer panel issues for one app.
  "wallet_cafebazaar_api_secret",
];

const SECRET_KEYS: ReadonlySet<string> = new Set([
  ...PROVISIONED_SECRETS.map((spec) => spec.key),
  ...OPERATOR_SECRET_KEYS,
]);

/**
 * The keys `ensureDbSecret` may provision, as a type.
 *
 * Narrow on purpose (#811): a DB secret that is not in this registry is a
 * secret no other surface knows about, which is exactly how the settings form
 * came to overwrite one and the public read came to publish one. Typing the
 * parameter makes registering it the same act as provisioning it, rather than a
 * second step somebody remembers.
 */
export type ProvisionedSecretKey = (typeof PROVISIONED_SECRETS)[number]["key"];

/** Whether this setting's value is credential material. */
export function isSecretSetting(key: string): boolean {
  return SECRET_KEYS.has(key);
}

/**
 * Whether this setting's value is a secret-box envelope at rest.
 *
 * Every secret, since #1108 — and it is still a separate question from
 * {@link isSecretSetting} rather than the same predicate twice, because "may
 * the world read it" and "is it encrypted at rest" can come apart again the
 * day a secret is added that a reader outside this process needs verbatim.
 *
 * 🔴 It used to be the provisioned set only, and the note here said why:
 * `security_captcha_secret` was read through the ordinary overlay and handed
 * straight to the provider, so encrypting it on write — as the first pass at
 * #811 did — would have sent an envelope to the provider as a key. The cure was
 * a reader that decrypts ({@link openOperatorSecret}), not a narrower
 * predicate; with the reader in place the exclusion had no reason left.
 */
export function isEncryptedAtRest(key: string): boolean {
  return SECRET_KEYS.has(key);
}

/** Whether an operator may CLEAR this secret — an operator-typed one may; a provisioned one may not. */
export function mayClearSecret(key: string): boolean {
  return OPERATOR_SECRET_KEYS.includes(key);
}

/**
 * An operator secret as its CONSUMER needs it: the plaintext, or null (#1108).
 *
 * Three states, all real on an upgraded instance:
 *
 * - an envelope — decrypted;
 * - a bare string — a row written before #1108, used as it is, so upgrading
 *   does not turn every protected sign-in into a provider rejection; the next
 *   admin write encrypts it;
 * - empty or absent — null, the "not configured" answer it always was.
 *
 * An envelope this instance cannot open (the key changed, the row was copied
 * from another instance) is logged and answers null. For the CAPTCHA secret
 * that means sign-in falls back to proof-of-work — still protected — rather
 * than refusing everyone at the door; and the envelope is never passed on as a
 * key, which is the failure the old exclusion existed to prevent.
 */
export function openOperatorSecret(raw: unknown, key: string): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const value = raw.trim();
  if (!isSecretEnvelope(value)) return value;
  try {
    return decryptSecret(value);
  } catch (err) {
    logger.error({ err, key }, "an encrypted operator secret could not be opened");
    return null;
  }
}

/** Every secret-valued setting key, for guards and for the admin surface. */
export function secretSettingKeys(): string[] {
  return [...SECRET_KEYS].sort();
}
