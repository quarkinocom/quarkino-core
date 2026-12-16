import { isbot } from "isbot";

/**
 * Is this read a person or a program? (M55 T55.2a, #434)
 *
 * ## Two passes, in this order, and the order is the design
 *
 * The IAB/ABC *International Spiders and Bots* method — the one the audited
 * traffic-measurement industry uses — classifies in two passes: a user-agent is
 * a valid browser only if it matches a list of **known browsers**, and it is
 * discarded if it matches a list of **known non-browsers**. Everything that
 * matches neither is a bot.
 *
 * That last clause is the whole point, and it is what a deny-list cannot do.
 * A deny-list answers "is this a crawler I have heard of", and its default
 * answer for anything new is *human* — so every scraper written this month
 * counts as a reader until somebody adds a pattern. The allow-list's default
 * answer is *bot*, and the cost of being wrong is an undercount of humans using
 * a browser nobody listed, which is a number a person can notice and fix. The
 * cost of the other mistake is an inflated figure nobody can see.
 *
 * So: **pass 1** asks whether this even looks like a browser. **Pass 2** asks
 * whether it is a known crawler wearing one, which is not hypothetical — the
 * evergreen Googlebot agent carries `Chrome/128` and `Safari/537.36` and sails
 * through pass 1. That is why the deny-list runs second rather than not at all.
 *
 * ## What this cannot do, stated rather than implied
 *
 * A crawler that copies a real browser's user-agent exactly is indistinguishable
 * from a browser here, because a user-agent is a self-declaration. Catching
 * those needs reverse DNS on the address (IDEA-55.4), which this does not claim
 * and does not do. The figure this produces is "reads that did not announce
 * themselves as a program", not "reads by humans".
 *
 * ## Pure, synchronous, no I/O
 *
 * A regex over a string (T55.2a AC10). A classifier that could block, throw or
 * reach the network would be a classifier that can fail a visit, and the visit
 * is the thing worth keeping.
 */

/**
 * Browser families, each requiring a version number.
 *
 * Deliberately short. This is a list of things that ARE browsers, not a list of
 * everything that might be one — a permissive allow-list is a deny-list with
 * extra steps.
 */
const BROWSER_FAMILIES: readonly RegExp[] = [
  /\bChrome\/\d/, // Chrome, and everything Chromium: Edge, Opera, Samsung
  /\bCriOS\/\d/, // Chrome on iOS, which carries no `Chrome/` token
  /\bFirefox\/\d/,
  /\bFxiOS\/\d/,
  /\bGecko\/\d/, // Firefox desktop's engine stamp
  /\bVersion\/\d[\d.]*(?: Mobile\/\S+)? Safari\/\d/, // Safari proper, never bare `Safari/`
  /\bOPR\/\d/,
  /\bEdg(?:e|A|iOS)?\/\d/,
  /\bSamsungBrowser\/\d/,
  /\bTrident\/\d/, // Internet Explorer 11
  /\bMSIE \d/,
];

/** Every real browser announces the Netscape lineage. Nothing else has to. */
const MOZILLA_PREFIX = /^Mozilla\/[45]\.0\b/;

/**
 * Whether a user-agent looks like a browser at all — the FIRST pass.
 *
 * Exported because the two passes are separately meaningful and separately
 * testable: this one answering `false` for a novel string is the assertion that
 * distinguishes this design from a deny-list (AC3).
 */
export function looksLikeBrowser(userAgent: string): boolean {
  if (!MOZILLA_PREFIX.test(userAgent)) return false;
  return BROWSER_FAMILIES.some((pattern) => pattern.test(userAgent));
}

/**
 * The verdict for one read.
 *
 * `null` or an empty header is a bot: a browser always sends a user-agent, so
 * its absence is a program that did not bother (AC4).
 */
export function classifyVisitor(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true;
  if (!looksLikeBrowser(userAgent)) return true;
  return isbot(userAgent);
}
