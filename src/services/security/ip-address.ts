import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/**
 * Turning an address into something storable, and matching a range
 * (M47 T47.3a).
 *
 * ## Why the exact address is hashed and the range is not
 *
 * The precedent keeps bare addresses indefinitely in `tracker_ips` and
 * `tracker_logs`. Abuse control needs a KEY and an EXPIRY, not an address book,
 * so an exact address is stored as an HMAC keyed with the instance's own
 * secret: matchable, because the check hashes the incoming address the same
 * way, and useless outside this deployment.
 *
 * A CIDR is stored in the clear, and the reason is arithmetic rather than
 * principle — a hash cannot be range-matched, so hashing it would make range
 * blocks impossible. A range also identifies a NETWORK rather than a person,
 * and an operator has to be able to read back what they blocked in order to
 * lift it.
 *
 * ## The parsing is deliberately strict
 *
 * A malformed CIDR that silently matched nothing would be a block an operator
 * believes is in place and is not — which is worse than a refusal, because
 * nobody goes looking for it.
 */

/** Domain separation, so this HMAC can never be confused with another use. */
const HASH_CONTEXT = "m47:ip-block:v1";

/**
 * HMAC an address with the instance secret.
 *
 * The secret is passed in rather than read from the environment so a test can
 * point at a different one, and so it is visible at every call site that this
 * value is keyed rather than a bare digest — a bare SHA of an IPv4 address is
 * trivially reversed by enumerating the whole space in seconds.
 */
export function hashAddress(address: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${HASH_CONTEXT}:${normaliseAddress(address)}`)
    .digest("hex");
}

/**
 * Normalise an address before hashing, so the same client always hashes the
 * same way.
 *
 * IPv6 is lower-cased; an IPv4-mapped IPv6 address (`::ffff:203.0.113.4`, which
 * is what a dual-stack listener reports for an IPv4 client) is reduced to its
 * IPv4 form. Without that, the same client blocked over IPv4 would walk
 * straight past the block over the mapped form.
 */
export function normaliseAddress(address: string): string {
  const trimmed = address.trim().toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(trimmed);
  return mapped ? mapped[1]! : trimmed;
}

export interface ParsedCidr {
  /** The network address as a big integer. */
  readonly network: bigint;
  /** The mask as a big integer. */
  readonly mask: bigint;
  readonly version: 4 | 6;
}

/** Parse `203.0.113.0/24` or `2001:db8::/32`. Returns null when malformed. */
export function parseCidr(cidr: string): ParsedCidr | null {
  const [addressPart, prefixPart, ...rest] = cidr.trim().split("/");
  if (!addressPart || !prefixPart || rest.length > 0) return null;
  // `Number("")` is 0, so an EMPTY prefix would parse as /0 — a range matching
  // every address on the internet, produced by a trailing slash somebody typed
  // by accident. The emptiness check above is the whole defence, and it is
  // worth its own line: this is the most dangerous typo this parser can meet.
  if (!/^\d{1,3}$/.test(prefixPart)) return null;

  const version = isIP(addressPart);
  if (version !== 4 && version !== 6) return null;

  const prefix = Number(prefixPart);
  const bits = version === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;

  const value = addressToBigInt(addressPart, version);
  if (value === null) return null;

  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix);
  // The network address, so `203.0.113.9/24` and `203.0.113.0/24` are the same
  // range — an operator typing the address they saw in a log should get the
  // range they meant rather than a block that matches nothing.
  return { network: value & mask, mask, version };
}

/** Whether a CIDR string is well-formed. Used to refuse one at save. */
export function isValidCidr(cidr: string): boolean {
  return parseCidr(cidr) !== null;
}

/**
 * Whether an address falls inside a range, INCLUDING at both boundaries
 * (T47.3a AC6).
 *
 * The boundaries are where an off-by-one lives, and an off-by-one here means a
 * block that misses the first or last address of every range it is given.
 */
export function addressInCidr(address: string, cidr: string): boolean {
  const parsed = parseCidr(cidr);
  if (!parsed) return false;

  const normalised = normaliseAddress(address);
  const version = isIP(normalised);
  // A v4 address is never inside a v6 range, and vice versa. Comparing them as
  // integers would produce confident nonsense.
  if (version !== parsed.version) return false;

  const value = addressToBigInt(normalised, parsed.version);
  if (value === null) return false;
  return (value & parsed.mask) === parsed.network;
}

/** An address as a big integer, or null when it is not one. */
function addressToBigInt(address: string, version: 4 | 6): bigint | null {
  if (version === 4) {
    const octets = address.split(".");
    if (octets.length !== 4) return null;
    let value = 0n;
    for (const octet of octets) {
      const n = Number(octet);
      if (!Number.isInteger(n) || n < 0 || n > 255) return null;
      value = (value << 8n) + BigInt(n);
    }
    return value;
  }
  return ipv6ToBigInt(address);
}

/** Expand and parse an IPv6 address, `::` shorthand included. */
function ipv6ToBigInt(address: string): bigint | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;

  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 0 : missing !== 0) return null;

  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8) return null;

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) + BigInt(parseInt(group, 16));
  }
  return value;
}
