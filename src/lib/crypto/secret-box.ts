import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/**
 * Reversible, authenticated encryption for secrets we must store and later use
 * verbatim — e.g. the SMTP password inside a notification channel's config
 * (M10). Distinct from src/utils/crypto.ts, whose hashing/HMAC helpers are all
 * one-way (OTP codes, refresh tokens) and cannot be reversed by design.
 *
 * Algorithm: AES-256-GCM with a random 96-bit IV per message and the 128-bit
 * auth tag retained, so decryption both recovers the plaintext and proves the
 * blob wasn't tampered with. The output is a self-describing, versioned string
 *
 *     v1:<iv>:<tag>:<ciphertext>        (each part base64url, no padding)
 *
 * so a future algorithm change is detectable and old blobs stay decryptable.
 *
 * Key: the ENCRYPTION_KEY env — 32 raw bytes, base64-encoded. It is read at the
 * moment of use (not import) so both the API and the separate worker process
 * pick it up from their own environment, and validated to be exactly 32 bytes.
 * Losing the key makes every stored secret unrecoverable — treat it like the
 * other standing secrets (never logged, injected at runtime, never committed).
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // 96-bit nonce, the GCM standard
const KEY_BYTES = 32; // AES-256
const VERSION = "v1";

function loadKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) {
    throw new Error("ENCRYPTION_KEY is not set — cannot encrypt or decrypt secrets.");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes (got ${key.length}); ` +
        "generate one with: openssl rand -base64 32",
    );
  }
  return key;
}

/** Encrypts a UTF-8 plaintext into the versioned `v1:iv:tag:ciphertext` blob. */
export function encryptSecret(plaintext: string): string {
  const key = loadKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

/**
 * Whether a stored string has the SHAPE this module writes (#811).
 *
 * Shape only — it does not decrypt, and a `true` here says nothing about
 * whether the key is right or the tag holds. That is the whole point of having
 * it: it separates "this column was overwritten with something that was never
 * a secret of ours" from "this is ours and will not open", and those two need
 * opposite responses. The first is an operator who typed a value into a form;
 * the second is a key problem, and healing quietly through it would rotate
 * every secret on the instance while looking like it worked.
 */
export function isSecretEnvelope(blob: string): boolean {
  const parts = blob.split(":");
  return parts.length === 4 && parts[0] === VERSION && parts.every((part) => part.length > 0);
}

/**
 * Decrypts a blob produced by {@link encryptSecret}. Throws if the format or
 * version is unrecognised, or if the GCM auth check fails (wrong key or any
 * tampering) — it never returns a wrong plaintext.
 */
export function decryptSecret(blob: string): string {
  const parts = blob.split(":");
  const [version, ivPart, tagPart, ctPart] = parts;
  if (parts.length !== 4 || version !== VERSION || !ivPart || !tagPart || !ctPart) {
    throw new Error("Malformed or unsupported encrypted secret.");
  }
  const key = loadKey();
  const iv = Buffer.from(ivPart, "base64url");
  const tag = Buffer.from(tagPart, "base64url");
  const ciphertext = Buffer.from(ctPart, "base64url");

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString("utf8");
}

/**
 * A stable fingerprint of a secret, for telling whether two secrets are the
 * same without keeping either (M71 T71.3): the reference-data sync compares
 * the SMTP password it was given with the one stored, and its ledger hashes
 * what it compares.
 *
 * Keyed with `ENCRYPTION_KEY` (HMAC-SHA-256), so the fingerprint of a weak
 * password cannot be reversed by hashing guesses: that needs the key, and the
 * key already decrypts the stored secret itself.
 */
export function secretDigest(plaintext: string): string {
  return createHmac("sha256", loadKey()).update(plaintext, "utf8").digest("hex");
}

/**
 * A keyed digest that belongs to one named use (M80, #1374).
 *
 * {@link secretDigest} is one key for every caller, so two callers hashing the
 * same value get the same digest and their columns can be joined by anybody who
 * can read both. Here the key is derived from `ENCRYPTION_KEY` and the scope
 * (HMAC as a key-derivation step, then HMAC of the value), so the same value
 * under two scopes shares nothing.
 */
export function scopedDigest(scope: string, value: string): string {
  const subkey = createHmac("sha256", loadKey()).update(`scoped-digest:v1:${scope}`).digest();
  return createHmac("sha256", subkey).update(value, "utf8").digest("hex");
}
