import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/**
 * A service client's key (M81 T81.13, D81.11): how it is made, read and compared.
 *
 * `qsk_<prefix>_<secret>`. The prefix is ten characters and public: it is what
 * the row is found by, and what a log line, an audit entry and the operator's
 * list name a key by. The secret is 43 characters of base64url from 32 random
 * bytes, shown once when the key is made and never stored: the row holds its
 * SHA-256.
 *
 * The shape is the one GitHub moved its tokens to and says why
 * (github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats):
 * a fixed word in front so a key is recognisable wherever it leaks, and an
 * underscore after it because it is not a base64 character and a double-click
 * selects the whole key. The word is what a secret scanner matches
 * (`SERVICE_KEY_PATTERN`, and `docs/service-clients.md` gives it to a partner).
 *
 * A plain SHA-256 and not a password hash: a slow, salted hash exists to make
 * guessing a human's password expensive, and there is nothing to guess in 256
 * random bits. A fast hash is also what lets every request be authenticated
 * without a cache of secrets.
 */

/** The word every key begins with. `q` for the product, `sk` for a service key. */
export const SERVICE_KEY_SCHEME = "qsk";

const PREFIX_LENGTH = 10;
const SECRET_BYTES = 32;
/** Lower case and digits: no character of it is a separator, in a key or in a log line. */
const PREFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A whole key, anchored. The pattern a secret scanner is given is this one without the anchors. */
export const SERVICE_KEY_PATTERN = /^qsk_([a-z0-9]{10})_([A-Za-z0-9_-]{43})$/;

/** A prefix as the admin surface shows it and a log line carries it. */
export const SERVICE_KEY_PREFIX_PATTERN = /^[a-z0-9]{10}$/;

export interface MintedKey {
  /** The whole key. The only copy there will ever be: it goes to the operator's response and nowhere else. */
  readonly key: string;
  readonly prefix: string;
  readonly secretHash: string;
}

export interface PresentedKey {
  readonly prefix: string;
  readonly secret: string;
}

/** SHA-256 of a secret, as the row holds it. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function mintPrefix(): string {
  let prefix = "";
  for (let at = 0; at < PREFIX_LENGTH; at += 1) {
    prefix += PREFIX_ALPHABET[randomInt(PREFIX_ALPHABET.length)];
  }
  return prefix;
}

/** A new key. Nothing here is written anywhere; the caller stores the prefix and the hash. */
export function mintKey(): MintedKey {
  const prefix = mintPrefix();
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  return {
    key: `${SERVICE_KEY_SCHEME}_${prefix}_${secret}`,
    prefix,
    secretHash: hashSecret(secret),
  };
}

/** The two parts of a presented key, or null when it is not shaped as one. */
export function parseKey(presented: string): PresentedKey | null {
  const match = SERVICE_KEY_PATTERN.exec(presented);
  return match ? { prefix: match[1]!, secret: match[2]! } : null;
}

/**
 * A hash nothing was ever issued for. An unknown prefix and a malformed key
 * are compared against it, so each costs the hash and the comparison a real
 * key costs and the time taken does not say which it was. Drawn per process:
 * it is not a secret, and it must not be a constant somebody could mint for.
 */
const DECOY_HASH = hashSecret(randomBytes(SECRET_BYTES).toString("base64url"));

/**
 * Whether `secret` is the one `storedHash` was made from, in constant time.
 * `storedHash` absent is the unknown prefix: the work is done and the answer
 * is no.
 */
export function secretMatches(secret: string, storedHash: string | undefined): boolean {
  const presented = Buffer.from(hashSecret(secret), "hex");
  const stored = Buffer.from(storedHash ?? DECOY_HASH, "hex");
  // Two SHA-256 digests are the same length. A stored value that is not one
  // (a row written by hand) matches nothing.
  const same = stored.length === presented.length && timingSafeEqual(presented, stored);
  return same && storedHash !== undefined;
}
