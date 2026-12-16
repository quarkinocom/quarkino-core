/**
 * English catalog — the outbound boundary (M65 T65.5, #503): what an operator
 * reads when this server declined to make a request.
 *
 * Raised by `src/lib/http/safe-fetch.ts` for every caller that fetches a URL
 * someone else supplied, so the kernel's. Moved out of the links milestone's
 * file (M72 T72.6).
 */
export const enOutbound: Readonly<Record<string, string>> = {
  // M65 T65.5 (#503): the outbound boundary. 🔒 These are the words an operator
  // reads when this server DECLINED to make a request, and they must never read
  // as "the link is dead" — a URL on a page here pointing at the internal
  // network is a far more interesting finding than a 404.
  "outbound.address_loopback":
    "That address is this machine itself. The request was refused by policy, not by the target.",
  "outbound.address_private":
    "That address is on a private network. The request was refused by policy \u2014 the link may be perfectly good from a browser inside that network.",
  "outbound.address_link_local":
    "That address is link-local. The request was refused by policy, not by the target.",
  "outbound.address_metadata":
    "That address is the cloud instance metadata service. The request was refused by policy \u2014 and a page pointing at it is worth looking into.",
  "outbound.address_reserved":
    "That address is in a reserved range that is never the public internet. The request was refused by policy.",
  "outbound.address_unparseable":
    "That host resolved to something this server could not read as an address, so the request was refused rather than attempted.",
  "outbound.scheme_not_allowed": "This server only follows http and https links.",
  "outbound.url_malformed": "That is not a URL this server can read.",
  "outbound.too_many_redirects": "That link redirected too many times.",
  "outbound.redirect_without_location": "That link redirected to nowhere.",
  "outbound.timeout": "That link did not answer in time.",
  "outbound.network_error": "That link could not be reached.",
};
