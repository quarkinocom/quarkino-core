import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { BadRequestError } from "../../../utils/app-error.js";

/**
 * Where a scheduled export is allowed to send bytes (M57 T57.10 AC5).
 *
 * ## A scheduled export is an SSRF primitive with a cron behind it
 *
 * Everything else in this system that fetches a URL does it once, in a request,
 * with somebody watching. This one runs unattended, on a timer, with a file of
 * real data in its hand — so an endpoint pointing at `169.254.169.254` is not a
 * misconfiguration, it is an exfiltration channel that keeps working.
 *
 * Two refusals, and they are different in kind:
 *
 * - **`https://` only, and it cannot be waived.** There is no "allow insecure"
 *   flag, because the only reason to want one is a test against a local bucket
 *   and the test driver already exists for that. A flag would be found by
 *   somebody debugging a certificate at four in the afternoon and left on.
 * - **No private, loopback or link-local address**, whether written as a literal
 *   or reached through DNS.
 *
 * ## What the DNS check can and cannot do, stated rather than implied
 *
 * Resolution happens at WRITE time. A name that resolves publicly now and
 * privately at delivery time — DNS rebinding — is not closed by this, and no
 * check at this layer can close it: the only place that could is the socket,
 * and the AWS SDK does not offer the seam. So the LITERAL check is the
 * load-bearing half, and it is deterministic; the DNS check raises the cost of
 * the obvious attempt and is honest about being a first pass.
 *
 * A name that does not resolve at all is refused too. It cannot be delivered to
 * either, and telling an operator now beats a `FAILED` run at two in the
 * morning.
 */

/** Injected by tests, so no case here reaches the network. */
export type HostLookup = (hostname: string) => Promise<string[]>;

const realLookup: HostLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

/** Names that never belong to a public host, whatever DNS says today. */
export function isLocalName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name.endsWith(".local") || name.endsWith(".internal") || name.endsWith(".home.arpa")) {
    return true;
  }
  // A bare label — `minio`, `storage` — is a container or an intranet name by
  // construction. A public endpoint always has a dot in it.
  return !name.includes(".");
}

/** An IPv4 literal that is not routable on the public internet. */
function isPrivateV4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 169 && b === 254) return true; // link-local, and the metadata endpoint
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast and reserved
  return false;
}

/** An IPv6 literal that is not routable, including the IPv4-mapped forms. */
function isPrivateV6(address: string): boolean {
  const value =
    address
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  if (value === "::1" || value === "::") return true;
  // `::ffff:10.0.0.1` is an IPv4 address wearing an IPv6 hat, and every rule
  // above applies to it unchanged.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped?.[1]) return isPrivateV4(mapped[1]);
  const head = parseInt(value.split(":")[0] || "0", 16);
  if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
  if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10, link-local
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateV4(address);
  if (family === 6) return isPrivateV6(address);
  return false;
}

/**
 * Refuse an endpoint a scheduled export must not deliver to.
 *
 * Returns the parsed URL so the caller stores a normalised form rather than
 * whatever was typed.
 */
export async function assertDeliverableEndpoint(
  raw: string,
  lookup: HostLookup = realLookup,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestError({
      messageKey: "transfer.destination.endpoint_invalid",
      params: { endpoint: raw },
    });
  }

  if (url.protocol !== "https:") {
    throw new BadRequestError({
      messageKey: "transfer.destination.endpoint_not_tls",
      params: { endpoint: raw },
    });
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isLocalName(host) || isPrivateAddress(host)) {
    throw new BadRequestError({
      messageKey: "transfer.destination.endpoint_private",
      params: { endpoint: raw },
    });
  }

  // A literal address needs no resolution — it IS the answer, and it has
  // already been checked.
  if (isIP(host) !== 0) return url;

  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new BadRequestError({
      messageKey: "transfer.destination.endpoint_unresolvable",
      params: { endpoint: raw },
    });
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new BadRequestError({
      messageKey: "transfer.destination.endpoint_private",
      params: { endpoint: raw },
    });
  }
  return url;
}
