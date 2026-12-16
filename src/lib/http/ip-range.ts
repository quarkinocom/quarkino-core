/**
 * Which IP addresses this process may never connect to (M65 T65.5, #503).
 *
 * A pure table and a pure predicate, separated from `safe-fetch.ts` so the
 * ranges can be driven by a corpus without a socket in sight. Getting one of
 * these wrong is the whole vulnerability, and a range table tested through an
 * HTTP client is a range table tested at one address per test.
 *
 * ## Why an ALLOW-nothing list rather than a deny-list of known-bad hosts
 *
 * The standard defence against server-side request forgery is not a URL
 * denylist. It is resolving the hostname and refusing the **resolved address**
 * when it falls in a range that is not on the public internet — because a
 * public hostname can resolve to a private address, and can change its answer
 * between the check and the fetch.
 *
 * So the question this file answers is "is this address somewhere on the public
 * internet", and every range below is an answer of "no" with a reason.
 */

/** Why an address was refused, as a message-catalog key. */
export type AddressRefusal =
  | "outbound.address_loopback"
  | "outbound.address_private"
  | "outbound.address_link_local"
  | "outbound.address_metadata"
  | "outbound.address_reserved"
  | "outbound.address_unparseable";

export interface DeniedRange {
  /** The first address of the range, as a big integer. */
  readonly from: bigint;
  readonly to: bigint;
  readonly reason: AddressRefusal;
  /** What it is, for the log line an operator reads. */
  readonly label: string;
}

/** Turn a dotted-quad into a number, or null when it is not one. */
function ipv4ToBigInt(address: string): bigint | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

/** `a.b.c.d/n` as a range over the 32-bit space. */
function v4(cidr: string, reason: AddressRefusal, label: string): DeniedRange {
  const [address, bits] = cidr.split("/");
  const base = ipv4ToBigInt(address!)!;
  const width = 32n - BigInt(bits!);
  const size = 1n << width;
  const from = (base >> width) << width;
  return { from, to: from + size - 1n, reason, label };
}

/**
 * The IPv4 ranges that are never the public internet.
 *
 * Each one is here because a request reaching it would be a request reaching
 * something this process can see and a stranger cannot — which is the entire
 * point of the attack.
 */
export const DENIED_IPV4: readonly DeniedRange[] = [
  v4("0.0.0.0/8", "outbound.address_reserved", "this network"),
  v4("10.0.0.0/8", "outbound.address_private", "private network"),
  v4("100.64.0.0/10", "outbound.address_private", "carrier-grade NAT"),
  v4("127.0.0.0/8", "outbound.address_loopback", "loopback"),
  // 🔴 The cloud metadata service lives at 169.254.169.254, inside link-local.
  // It is the single most valuable target of an SSRF — on most providers it
  // hands out credentials to anything that asks from inside the machine — so it
  // gets its own row rather than being covered silently by the range around it.
  v4("169.254.169.254/32", "outbound.address_metadata", "cloud instance metadata"),
  v4("169.254.0.0/16", "outbound.address_link_local", "link-local"),
  v4("172.16.0.0/12", "outbound.address_private", "private network"),
  v4("192.0.0.0/24", "outbound.address_reserved", "IETF protocol assignments"),
  v4("192.0.2.0/24", "outbound.address_reserved", "documentation"),
  v4("192.168.0.0/16", "outbound.address_private", "private network"),
  v4("198.18.0.0/15", "outbound.address_reserved", "benchmarking"),
  v4("198.51.100.0/24", "outbound.address_reserved", "documentation"),
  v4("203.0.113.0/24", "outbound.address_reserved", "documentation"),
  v4("224.0.0.0/4", "outbound.address_reserved", "multicast"),
  v4("240.0.0.0/4", "outbound.address_reserved", "reserved"),
];

/**
 * Expand an IPv6 address to its 128-bit value, or null.
 *
 * Handles `::` compression and the IPv4-mapped tail (`::ffff:127.0.0.1`), which
 * is the form a dual-stack resolver hands back and the form a table that only
 * knows about colons would wave straight through.
 */
export function ipv6ToBigInt(address: string): bigint | null {
  let text = address.trim().toLowerCase();
  // A zone index (`fe80::1%eth0`) is about which interface, not which address.
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);

  // An IPv4 tail becomes two more hextets before anything else is decided.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const mapped = ipv4ToBigInt(tail);
    if (mapped === null) return null;
    const high = (mapped >> 16n) & 0xffffn;
    const low = mapped & 0xffffn;
    text = `${text.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(":") : []) : null;

  let groups: string[];
  if (rest === null) {
    groups = head;
    if (groups.length !== 8) return null;
  } else {
    const missing = 8 - head.length - rest.length;
    if (missing < 0) return null;
    groups = [...head, ...Array<string>(missing).fill("0"), ...rest];
  }

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(`0x${group}`);
  }
  return value;
}

function v6(prefix: string, bits: number, reason: AddressRefusal, label: string): DeniedRange {
  const base = ipv6ToBigInt(prefix)!;
  const width = BigInt(128 - bits);
  const size = 1n << width;
  const from = (base >> width) << width;
  return { from, to: from + size - 1n, reason, label };
}

/** The IPv6 ranges that are never the public internet. */
export const DENIED_IPV6: readonly DeniedRange[] = [
  v6("::", 128, "outbound.address_reserved", "unspecified"),
  v6("::1", 128, "outbound.address_loopback", "loopback"),
  v6("fc00::", 7, "outbound.address_private", "unique local"),
  v6("fe80::", 10, "outbound.address_link_local", "link-local"),
  v6("ff00::", 8, "outbound.address_reserved", "multicast"),
  // The NAT64 well-known prefix carries an embedded IPv4 address, and a
  // translator on the path will happily deliver it to a private one.
  v6("64:ff9b::", 96, "outbound.address_reserved", "NAT64 translation"),
];

export interface AddressVerdict {
  allowed: boolean;
  reason?: AddressRefusal;
  label?: string;
}

/**
 * May this process connect to this address?
 *
 * 🔒 The one predicate. `safe-fetch.ts` asks it inside the connection's own DNS
 * lookup, which is what closes the window between checking an address and
 * connecting to it — a hostname that answers with a public address once and a
 * private one a moment later would otherwise walk straight through.
 *
 * An address that cannot be parsed is REFUSED, not allowed. Failing closed here
 * costs a request that would probably have failed anyway; failing open costs
 * whatever is listening on the address nobody could read.
 */
export function isAddressAllowed(
  address: string,
  denied: { v4?: readonly DeniedRange[]; v6?: readonly DeniedRange[] } = {},
): AddressVerdict {
  const v4Ranges = denied.v4 ?? DENIED_IPV4;
  const v6Ranges = denied.v6 ?? DENIED_IPV6;

  const four = ipv4ToBigInt(address);
  if (four !== null) return against(four, v4Ranges);

  const six = ipv6ToBigInt(address);
  if (six === null) {
    return { allowed: false, reason: "outbound.address_unparseable", label: "unparseable" };
  }

  // An IPv4-mapped IPv6 address (`::ffff:169.254.169.254`) IS an IPv4 address
  // as far as the socket is concerned, so it is judged by the IPv4 table. A
  // table that only looked at the v6 ranges would let the metadata service
  // through under a different spelling — which is the classic bypass.
  const V4_MAPPED_PREFIX = 0xffffn << 32n;
  if (six >> 32n === V4_MAPPED_PREFIX >> 32n) {
    return against(six & 0xffffffffn, v4Ranges);
  }
  return against(six, v6Ranges);
}

function against(value: bigint, ranges: readonly DeniedRange[]): AddressVerdict {
  for (const range of ranges) {
    if (value >= range.from && value <= range.to) {
      return { allowed: false, reason: range.reason, label: range.label };
    }
  }
  return { allowed: true };
}

/**
 * The table an operator may deliberately widen to (#757), and what it still refuses.
 *
 * 🔴 **This exists for exactly one deployment shape**: a storefront that lives
 * beside this server rather than on the public internet — a container on the
 * same host, a service name on a compose network, a box on the office LAN. That
 * is a normal way to run this product, and refusing it would silently stop an
 * instance's content from revalidating.
 *
 * So the widening is **scoped to the two classes such a deployment actually
 * uses** — private and loopback — and to nothing else. Everything below stays
 * refused even with the opt-out on:
 *
 * - 🔴 **the cloud metadata service**, which is never a storefront and is the
 *   whole reason this boundary exists. An operator who could be tricked into
 *   pointing a webhook at `169.254.169.254` gains nothing legitimate by it, so
 *   there is no setting that permits it;
 * - the rest of **link-local**, for the same reason one step out;
 * - **reserved, multicast, broadcast and NAT64**, none of which anybody serves
 *   a website from.
 *
 * The opt-out is therefore not "turn the boundary off". It is "this deployment
 * has an internal storefront", which is a much smaller claim and the only one
 * an operator actually needs to make.
 */
export const PRIVATE_NETWORK_ALLOWED: {
  v4: readonly DeniedRange[];
  v6: readonly DeniedRange[];
} = {
  v4: DENIED_IPV4.filter(
    (range) =>
      range.reason !== "outbound.address_private" && range.reason !== "outbound.address_loopback",
  ),
  v6: DENIED_IPV6.filter(
    (range) =>
      range.reason !== "outbound.address_private" && range.reason !== "outbound.address_loopback",
  ),
};
