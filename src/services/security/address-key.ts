import { ensureDbSecret } from "../settings/ensure-secret.js";
import { PROVISIONED_SECRETS } from "../settings/secret-settings.js";

/**
 * The key every stored IP-address hash is an HMAC under (#1277).
 *
 * It used to be `JWT_SECRET`. That made the session-signing key the identity
 * of every address the abuse controls had ever seen, so rotating it — the
 * first response to a suspected leak — silently lifted every single-address
 * block: the rows stayed, and no address hashed to them any more. The login
 * attempt and abuse counters restarted the same way.
 *
 * So the key is its own now, and used for nothing else. It is a DB-stored
 * secret like the preview and webhook secrets (the white-label rule: every
 * instance mints its own, sealed with `ENCRYPTION_KEY`, with no env var to set),
 * provisioned by the seed and, for an instance that predates it, on first use.
 *
 * Read once per process and kept: the gate hashes on the hot path, and the key
 * never changes under a running process. It is read from the INSTANCE row, not
 * through the organisation overlay — an address block is instance-wide, and a
 * tenant cannot re-key it.
 *
 * No transition reads the old `JWT_SECRET` hashes. Nothing is installed yet
 * (P1), and the development databases that hold older blocks are rebuilt in M73
 * T73.6; a dual read would be permanent complexity guarding no instance.
 */

export const ADDRESS_HASH_KEY = "address_hash_key";

const SPEC = PROVISIONED_SECRETS.find((spec) => spec.key === ADDRESS_HASH_KEY)!;

let pending: Promise<string> | null = null;

async function load(): Promise<string> {
  try {
    return (await ensureDbSecret(ADDRESS_HASH_KEY, { label: SPEC.label, group: SPEC.group })).value;
  } catch {
    // Two processes minting it at once: the loser's insert meets the unique
    // key, and the winner's row, now present, is the answer.
    return (await ensureDbSecret(ADDRESS_HASH_KEY, { label: SPEC.label, group: SPEC.group })).value;
  }
}

/** The address-hash key, loaded (or minted) once per process. */
export function addressHashKey(): Promise<string> {
  pending ??= load().catch((error: unknown) => {
    // A failed load is not remembered: the next call tries again.
    pending = null;
    throw error;
  });
  return pending;
}

/** Test seam: forget the key, so the next call reads (or mints) it again. */
export function resetAddressHashKeyForTests(): void {
  pending = null;
}
