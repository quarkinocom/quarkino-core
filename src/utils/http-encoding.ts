/**
 * What a header or an address may carry (F-411, F-422).
 *
 * Node refuses a header value with a character beyond Latin-1, so a Persian
 * file name or a link to a Persian slug that goes into a header as it is turns
 * into an error instead of a download or a redirect. Both helpers here are the
 * one place that writes the right form.
 */

/** Characters that are never written raw into an address. */
const UNSAFE_IN_URL = /[\u0000-\u0020"<>\\^`{|}\u007f-\u{10ffff}]/u;

/**
 * Percent-encode what an address may not carry raw — controls, spaces, quotes,
 * brackets and every non-ASCII character — and leave the rest alone.
 *
 * Idempotent: an existing `%XX` stays as it is, and reserved delimiters
 * (`/ ? # & = : @ …`) are not touched, so a whole address, a path or a query
 * string all go through the same function, and a value that was already
 * encoded is not encoded twice.
 */
export function encodeUrlNonAscii(url: string): string {
  let out = "";
  for (const ch of url) {
    out += UNSAFE_IN_URL.test(ch) ? encodeURIComponent(ch) : ch;
  }
  return out;
}

/** A name safe for the quoted ASCII form of `filename=`. */
function asciiFallback(name: string): string {
  let out = "";
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || ch === '"' || ch === "\\" || ch === "%" || code === 0x7f) continue;
    out += code > 0x7e ? "_" : ch;
  }
  return out.trim().replace(/^_+$/, "") || "download";
}

/** RFC 5987 `value-chars` for `filename*`. */
function rfc5987(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * A `Content-Disposition: attachment` value for a file name (RFC 6266).
 *
 * A name in plain ASCII is written as `filename="…"` alone, exactly as before.
 * Any other name also gets `filename*=UTF-8''…`, with an ASCII fallback beside
 * it for the clients that do not read the starred form.
 */
export function attachmentDisposition(name: string): string {
  const cleaned = [...name]
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f && ch !== '"' && ch !== "\\";
    })
    .join("")
    .trim();
  const shown = cleaned || "download";
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(shown)) return `attachment; filename="${shown}"`;
  return `attachment; filename="${asciiFallback(shown)}"; filename*=UTF-8''${rfc5987(shown)}`;
}
