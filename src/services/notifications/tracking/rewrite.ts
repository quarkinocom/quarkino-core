import { clickToken, openToken } from "./tokens.js";

/**
 * Turning a rendered email into a tracked one (M51 T51.4c, D51.3).
 *
 * Two edits and no others: every `http(s)` link becomes a redirector URL
 * carrying an INDEX into the destinations stored with the delivery, and a 1×1
 * image is appended before `</body>`.
 *
 * ## Known limitation, recorded rather than discovered later
 *
 * The practice recommends a dedicated tracking subdomain, so that a filter
 * downgrading the tracker does not downgrade the sending domain with it. This
 * instance has one host, so the tracking links share it. That is a
 * deliverability cost the owner is taking knowingly, not an oversight — and it
 * is why the base URL is a setting rather than a constant: an instance that
 * later acquires a second host changes one row.
 *
 * ## What is NOT rewritten
 *
 * `mailto:`, `tel:` and any relative link — none of them is a click we can
 * observe, and rewriting one would break it. And the unsubscribe link is left
 * alone deliberately, in both its forms: routing a person's attempt to STOP receiving messages
 * through a tracker is the one link where the observation is least welcome and
 * a failure most damaging.
 */

/** The href of every trackable link in a rendered body, in document order. */
const HREF = /href\s*=\s*"([^"]*)"/gi;

function isTrackable(href: string): boolean {
  if (!/^https?:\/\//i.test(href)) return false;
  // Both ways out, whatever host they are on: the newsletter's unsubscribe,
  // and the account's one-click marketing opt-out a soft opt-in message
  // carries (F-063). A rewritten opt-out also died with the delivery row the
  // redirector reads, so a message kept past its retention could not be left.
  return !/\/(newsletter\/unsubscribe|notifications\/opt-out)\//i.test(href);
}

/**
 * The text of an attribute value, as the browser reads it (F-243).
 *
 * An `href` is HTML: `?a=1&amp;b=2` is the address `?a=1&b=2`. The redirector
 * answers with what is stored, so storing the spelling sent a reader to
 * `?a=1&amp;b=2`, and a destination with two parameters lost the second. Only
 * the references an attribute value can carry: the five named ones and numeric
 * ones, each decoded once.
 */
function decodeAttribute(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, ref: string) => {
    const lower = ref.toLowerCase();
    if (lower.startsWith("#x")) return fromCodePoint(Number.parseInt(lower.slice(2), 16), whole);
    if (lower.startsWith("#")) return fromCodePoint(Number.parseInt(lower.slice(1), 10), whole);
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[lower] ?? whole;
  });
}

function fromCodePoint(code: number, fallback: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : fallback;
}

/** The destinations to store on the delivery, in the order the tokens index. */
export function extractTrackableLinks(html: string): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(HREF)) {
    const href = match[1] ?? "";
    if (isTrackable(href)) out.push(decodeAttribute(href));
  }
  return out;
}

/**
 * Rewrite the body to point at the redirector, and append the open pixel.
 *
 * `links` must be what {@link extractTrackableLinks} returned for this same
 * body, because the index in each token IS the position in that array.
 */
export function applyTracking(
  html: string,
  deliveryId: string,
  links: readonly string[],
  baseUrl: string,
): string {
  let index = 0;
  const rewritten = html.replace(HREF, (whole, href: string) => {
    if (!isTrackable(href)) return whole;
    const token = clickToken(deliveryId, index);
    index += 1;
    return `href="${baseUrl}/notifications/track/click/${token}"`;
  });

  // Zero-size, alt-less, at the very end: it is not content, and a reader whose
  // client blocks images should see nothing where it was.
  const pixel =
    `<img src="${baseUrl}/notifications/track/open/${openToken(deliveryId)}" ` +
    `width="1" height="1" alt="" style="display:none;width:1px;height:1px;" />`;

  return rewritten.includes("</body>")
    ? rewritten.replace("</body>", `${pixel}</body>`)
    : rewritten + pixel;
}
