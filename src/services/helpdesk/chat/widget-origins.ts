/**
 * The sites that may embed a widget (#183 D2, livechat-technical §2.2, §3.1):
 * what an operator may write in `allowedOrigins`, and how a request's `Origin`
 * is matched against it. Pure: no I/O.
 *
 * ## What an entry is
 *
 * One origin, exactly: `https://` + a host name + an optional port, as a
 * browser serialises it in the `Origin` header (`URL.origin`). It is stored in
 * that form, so a match is string equality and nothing else.
 *
 * Refused, each on purpose:
 *
 * - **Any scheme but `https:`.** The design names no `http:` exception, not
 *   even for `localhost`, so there is none: a widget's visitor token is a
 *   credential, and a page served in the clear hands it to the network.
 * - **A wildcard** (`*`, `*.example.com`): the design names none. One site per
 *   entry; a seller with three shops writes three.
 * - **A path, a query, a fragment, a user or a password.** An origin has none;
 *   accepting `https://shop.example/path` would store something no browser
 *   ever sends, so the entry would admit nobody while reading as if it did.
 * - **An address** (`https://203.0.113.4`, `https://[::1]`), **a single label**
 *   (`https://intranet`) **and a trailing dot** (`https://shop.example.`): a
 *   page that embeds a public chat has a public name, and `shop.example.` is a
 *   second spelling of `shop.example` that a browser serialises as written.
 * - **Whitespace, a control character or a backslash** anywhere, which the URL
 *   parser would otherwise quietly drop or turn into a slash.
 *
 * ## How a request is matched
 *
 * {@link originAllowed}: the header as the browser sent it, compared with each
 * stored entry for equality. No prefix, no suffix, no parsing of the header:
 * `https://shop.example.evil.test`, `http://shop.example` and
 * `https://shop.example:8443` are three origins that are not
 * `https://shop.example`. An empty list admits nobody.
 */

/** The most entries one widget holds. */
export const WIDGET_ORIGINS_MAX = 20;
/** The longest entry, as written: a host name is at most 253 characters. */
export const WIDGET_ORIGIN_MAX_LENGTH = 300;

/** `scheme://authority` and at most one trailing slash: no path, query, fragment or user. */
const SHAPE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#@\\\s]+\/?$/;
/** A DNS label, after the parser lower-cased it and turned a Unicode name into punycode. */
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** Whitespace or a backslash, which the parser drops or rewrites. */
const UNSAFE = /[\s\\]/;

/** A control character (below U+0020, or DEL), which the parser silently strips. */
function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * One entry as an operator wrote it, in the form a browser sends it, or null
 * when it is not an origin this widget may name.
 */
export function normaliseWidgetOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > WIDGET_ORIGIN_MAX_LENGTH) {
    return null;
  }
  if (UNSAFE.test(raw) || hasControl(raw) || raw.includes("*") || !SHAPE.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
  if (url.port === "0") return null;
  const host = url.hostname;
  if (host.endsWith(".") || host.startsWith("[")) return null;
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
  // The last label of a name is never all digits; of a dotted address it is.
  if (/^\d+$/.test(labels[labels.length - 1]!)) return null;
  return url.origin;
}

/** What {@link normaliseWidgetOrigins} made of a list: the entries, or the positions refused. */
export type NormalisedOrigins = { ok: true; origins: string[] } | { ok: false; invalid: number[] };

/**
 * A whole list, normalised and with its duplicates dropped (two spellings of
 * one origin are one entry). The positions of the entries refused, when any is.
 */
export function normaliseWidgetOrigins(list: readonly unknown[]): NormalisedOrigins {
  const origins: string[] = [];
  const invalid: number[] = [];
  list.forEach((raw, index) => {
    const origin = normaliseWidgetOrigin(raw);
    if (origin === null) invalid.push(index);
    else if (!origins.includes(origin)) origins.push(origin);
  });
  return invalid.length > 0 ? { ok: false, invalid } : { ok: true, origins };
}

/**
 * Whether a request's `Origin` header names one of the widget's sites: equal,
 * character for character, to a stored entry. Absent, empty, `null` (an opaque
 * origin) or anything else is no.
 */
export function originAllowed(allowed: readonly string[], origin: unknown): boolean {
  return typeof origin === "string" && origin !== "" && allowed.includes(origin);
}
