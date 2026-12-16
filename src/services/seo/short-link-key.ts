import { randomInt } from "node:crypto";

/**
 * Short-link keys (M47 T47.2a).
 *
 * ## The entropy follows the TARGET's visibility, and that is the whole design
 *
 * A six-character key in front of a published article is fine: enumerating the
 * space discovers things that were already public, so the only cost is
 * somebody's bandwidth. The same six characters in front of an unpublished
 * draft is a directory of everything the business is about to announce, and
 * walking it costs an afternoon. That asymmetry — same mechanism, completely
 * different consequence — is the classic short-link leak, and the reason the
 * key length is decided by what it points at rather than by taste.
 *
 * So: `PUBLIC` targets get a short, friendly key; anything else gets one drawn
 * from a space nobody walks.
 *
 * ## The alphabet
 *
 * Lower-case letters and digits, minus the four characters that are read wrong
 * when a code is copied off a printed box or read down a phone: `l`/`1` and
 * `o`/`0`. Thirty-two symbols, which also makes the entropy arithmetic exact —
 * five bits a character.
 */

/** Unambiguous base32: no `l`, `1`, `o` or `0`. */
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** Bits of entropy per character, given a 32-symbol alphabet. */
const BITS_PER_CHAR = 5;

/**
 * A public target's key length. 7 × 5 = 35 bits.
 *
 * Enough that a collision needs tens of thousands of links before the retry
 * loop earns its keep, and short enough to print. Guessing one is possible with
 * effort and discovers a page anybody could already read.
 */
export const PUBLIC_KEY_LENGTH = 7;

/**
 * A non-public target's key length. 26 × 5 = 130 bits.
 *
 * The comparison that matters is not with the public key but with a session
 * token: this is a bearer capability for something nobody has published, so it
 * is sized like one. At 130 bits the space is not enumerable by anybody, ever.
 */
export const PRIVATE_KEY_LENGTH = 26;

/** The smallest key an OPERATOR may choose, for a public target. */
export const MIN_MANUAL_KEY_LENGTH = 3;

/** The largest, so a key stays a key rather than a path. */
export const MAX_KEY_LENGTH = 64;

/** What an operator-chosen key may contain. Same alphabet, plus `-`. */
export const MANUAL_KEY_PATTERN = /^[a-z0-9-]+$/;

/**
 * Whether a short link's target is something the public can already reach.
 *
 * The one input to the entropy decision, named rather than inlined so the
 * decision is greppable.
 */
export type TargetVisibility = "public" | "private";

/** How many bits of entropy a key of this length carries. */
export function keyEntropyBits(key: string): number {
  return key.length * BITS_PER_CHAR;
}

/**
 * Generate a key whose length follows the target's visibility.
 *
 * `randomInt` from `node:crypto`, never `Math.random`: a predictable generator
 * in front of a private target is the same leak as a short key, arrived at by a
 * different route.
 */
export function generateShortLinkKey(visibility: TargetVisibility): string {
  const length = visibility === "public" ? PUBLIC_KEY_LENGTH : PRIVATE_KEY_LENGTH;
  let key = "";
  for (let i = 0; i < length; i += 1) key += ALPHABET[randomInt(ALPHABET.length)];
  return key;
}

/** A key cannot hold a wildcard (`MANUAL_KEY_PATTERN`), so a search for one finds nothing. */
export { escapeLikePattern } from "../../utils/like-pattern.js";

/**
 * Path segments a short-link key may never take.
 *
 * Every top-level prefix the API registers, plus a handful an operator would
 * expect to be reserved. `short-links.test.ts` asserts this list still
 * covers every registered route, so a route added next year cannot be shadowed
 * by a short link somebody made this year — which would be an outage nobody
 * would think to look for here.
 *
 * The core's words. A module's, a project's included, are not written here:
 * they are the root segments its routes take, which the app derives from what
 * every known unit declares and from every route it registers
 * (`FastifyInstance.routeSegments`, #1380), and are passed to
 * {@link isReservedKey}.
 */
export const RESERVED_KEYS: readonly string[] = [
  "admin",
  "auth",
  "cart",
  "cases",
  "catalog",
  // M52 T52.6 (#717): the public read of a curated rail is `/collections/:key`.
  // A short link shadowing the segment would take every rail on the site off
  // the air at once, which is the loudest version of the failure this list
  // exists to prevent.
  "collections",
  "checkout",
  "config",
  "documents",
  "content",
  "forms",
  "health",
  "inventory",
  "media",
  "menus",
  "me",
  // W5.15 (#1043): the public membership shelf is `GET /membership/plans`, and
  // it is the first PUBLIC route added under a prefix the catalogue of reserved
  // words did not already hold. A short link shadowing the segment would take
  // the pricing page off the air — the page a shopper reaches before paying.
  "membership",
  "newsletter",
  // M51 T51.4c (#342): the two public tracking endpoints live under
  // `/notifications/track/...`, and a short link shadowing the segment would
  // silently stop every open and click being recorded — a failure that looks
  // like "nobody reads our email" rather than like an outage.
  "notifications",
  "orders",
  // M81 T81.8: the payment methods on offer and the gateway's return are
  // `/payments/...`. A short link shadowing the segment would send a payer
  // coming back from a gateway somewhere else, before their payment settled.
  "payments",
  "profiles",
  // M81 T81.3: the live connections. A short link shadowing the segment would
  // turn every stream into a redirect.
  "realtime",
  "reference",
  "s",
  "search",
  // M81 T81.13: where an outside service calls with its own key. A short link
  // shadowing the segment would answer a partner's back end with a redirect.
  "service",
  "seo",
  "settings",
  "shipping",
  "taxonomies",
  "ugc",
  "wallet",
  "webhooks",
  // Not routes, but words an operator would be surprised to lose to a link.
  "api",
  "assets",
  "static",
  "robots.txt",
  "sitemap.xml",
];

const RESERVED = new Set(RESERVED_KEYS);

/**
 * Whether a key is a word no short link may take: one of the core's, or a root
 * segment of the app's routes (`routeSegments`, which the caller has from the
 * answering app).
 */
export function isReservedKey(key: string, routeSegments: ReadonlySet<string>): boolean {
  const word = key.toLowerCase();
  return RESERVED.has(word) || routeSegments.has(word);
}
