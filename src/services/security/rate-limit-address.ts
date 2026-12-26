import { isIPv4, isIPv6 } from "node:net";

/**
 * The address a per-address limit counts by (#310).
 *
 * One person over IPv6 holds a whole /64: their provider hands out the prefix
 * and the device picks, and rotates, the rest (RFC 4291 §2.5.1, RFC 8981).
 * Counted by the full address, every new address is a fresh budget and the
 * limit stops nobody. So an IPv6 address counts by its /64, and an IPv4 address
 * by itself. An IPv4-mapped address (`::ffff:203.0.113.4`, what a dual-stack
 * listener reports for an IPv4 client) counts as the IPv4 address it carries.
 * This is what `@fastify/rate-limit` does in its own default key
 * (`ipv6Subnet: 64`), which a route that names a `keyGenerator` replaces.
 *
 * /64 and not wider: a provider may give a home a /56 or a whole /48, and whoever
 * holds one still has that many budgets, but a wider bucket counts strangers
 * together wherever a provider gives each a /64 (RFC 6177 asks for at least one).
 *
 * The address is normalised first (`::` expanded, each group four lower-case
 * hex digits, a zone dropped), so two spellings of one prefix are one bucket.
 * Anything that is no address is its own bucket, trimmed: a proxy that reports
 * garbage is limited, not let through.
 *
 * 🔴 For what a counter counts by and nothing else. What is stored (a session's
 * address, a sign-in's, the audit log) keeps the whole address, and so do a ban's
 * hash and the abuse counters that become one: a ban is matched by the hash it
 * was counted under.
 */
export function rateLimitAddress(raw: string): string {
  const address = raw.trim();
  if (isIPv4(address)) return address;
  const unzoned = address.split("%")[0]!;
  if (!isIPv6(unzoned)) return address;
  const groups = expandIPv6(unzoned);
  if (isMappedIPv4(groups)) {
    return [groups[6]!, groups[7]!]
      .flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 0xff])
      .join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** `::ffff:a.b.c.d`: five zero groups, then `ffff`. */
function isMappedIPv4(groups: readonly string[]): boolean {
  return groups.slice(0, 5).every((g) => g === "0000") && groups[5] === "ffff";
}

/** Eight groups of four lower-case hex digits; the caller checked `isIPv6`. */
function expandIPv6(address: string): string[] {
  let text = address.toLowerCase();
  // A trailing dotted IPv4 is the last two groups.
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    const tail = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    text = text.slice(0, dotted.index) + tail;
  }
  const [head, rest] = text.split("::") as [string, string | undefined];
  const left = head === "" ? [] : head.split(":");
  const right = rest === undefined || rest === "" ? [] : rest.split(":");
  const fill = rest === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right].map((g) => g.padStart(4, "0"));
}
