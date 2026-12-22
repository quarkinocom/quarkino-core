/**
 * `TRUST_PROXY` as Fastify's `trustProxy` option.
 *
 * `true` and `false` keep their meaning (every hop, or none). Anything else is
 * a comma-separated list of addresses or CIDRs, and only a request whose peer
 * is in the list has its `X-Forwarded-For` believed.
 */
export function parseTrustProxy(raw: string | undefined): boolean | string[] {
  const value = (raw ?? "").trim();
  if (value === "" || value.toLowerCase() === "false") return false;
  if (value.toLowerCase() === "true") return true;
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return entries.length === 0 ? false : entries;
}
