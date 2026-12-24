/**
 * `TRUST_PROXY` as Fastify's `trustProxy` option.
 *
 * - `false` (or empty): no hop is believed; the client is the peer.
 * - A comma-separated list of addresses, CIDRs, or the names `loopback`,
 *   `linklocal` and `uniquelocal` (the private ranges): `X-Forwarded-For` is
 *   believed only from a peer in the list, and only as far back as the hops
 *   in it. `loopback,uniquelocal` is the deploy files' default (#241): the
 *   proxy on the same host, or on the private network, and nobody else.
 * - `true`: every hop, so the left-most `X-Forwarded-For` address, which the
 *   caller writes. Safe only where the edge proxy overwrites the header.
 *
 * A count of hops is refused. Fastify cannot check the immediate peer against
 * a count, so it fails closed and believes no hop at all
 * (`fastify/lib/request.js`, `getTrustProxyFn`): every client would then
 * share the proxy's address, and its one rate-limit bucket. Refused at boot,
 * with what to write instead, rather than quietly meaning that.
 */
export function parseTrustProxy(raw: string | undefined): boolean | string[] {
  const value = (raw ?? "").trim();
  if (value === "" || value.toLowerCase() === "false") return false;
  if (value.toLowerCase() === "true") return true;
  if (/^\d+$/.test(value)) {
    throw new Error(
      `TRUST_PROXY=${value} is a count of hops, which Fastify reads as "believe no hop": ` +
        "every client would share the proxy's address. Name the proxies instead: " +
        "loopback,uniquelocal (a proxy on this host or the private network), or their " +
        "addresses or CIDRs.",
    );
  }
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return entries.length === 0 ? false : entries;
}
