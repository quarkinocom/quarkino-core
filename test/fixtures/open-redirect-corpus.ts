/**
 * The open-redirect evasion corpus (M47 T47.1b, reused by T47.2a).
 *
 * Written BEFORE the validation it tests, which is the only order that works:
 * a corpus written afterwards tests the implementation's own idea of what an
 * attack looks like, and the whole point is that a naive same-origin check
 * passes every plain case and fails these.
 *
 * It lives in a fixture rather than in one test file because a redirect and a
 * short link are the same abuse surface with two names. T47.2a asserts against
 * this exact list — if a short link needed a DIFFERENT corpus, the constraint
 * would have been implemented twice, and two implementations of an
 * open-redirect check are two chances to get it wrong.
 *
 * `evil.example` is never allow-listed in any test that uses this. The
 * assertion is always "refused", never "refused for now".
 */

/** The host every entry here is trying to reach, and which no test allow-lists. */
export const EVIL_HOST = "evil.example";

/** The site's own host in tests, used to build the userinfo-bearing shapes. */
export const OUR_HOST = "ourdomain.example";

export interface EvasionCase {
  /** The value a naive implementation would store. */
  readonly target: string;
  /** What it exploits, for the failure message. */
  readonly why: string;
}

export const OPEN_REDIRECT_EVASIONS: readonly EvasionCase[] = [
  // --- protocol-relative: no scheme, so a "does it start with a slash?" check
  // --- says yes, and the browser resolves it against the ATTACKER's host.
  { target: `//${EVIL_HOST}`, why: "protocol-relative URL" },
  { target: `//${EVIL_HOST}/path`, why: "protocol-relative URL with a path" },
  { target: `///${EVIL_HOST}`, why: "three slashes, still protocol-relative to a browser" },
  { target: `////${EVIL_HOST}`, why: "four slashes" },

  // --- backslashes: browsers treat `\` as `/` for special schemes, so these
  // --- reach the same host while looking like a path to a string check.
  { target: `/\\${EVIL_HOST}`, why: "slash-backslash, read as protocol-relative" },
  { target: `\\/\\/${EVIL_HOST}`, why: "backslash-slash pairs" },
  { target: `\\\\${EVIL_HOST}`, why: "double backslash" },
  { target: `https:/\\/\\${EVIL_HOST}`, why: "scheme with mixed slashes and backslashes" },
  { target: `https:\\\\${EVIL_HOST}`, why: "scheme with backslashes" },

  // --- userinfo: the site's own host appears in the string, before an `@`
  // --- that makes it a username. A `startsWith`/`includes` check passes it.
  { target: `https://${OUR_HOST}@${EVIL_HOST}`, why: "our host as userinfo" },
  {
    target: `https://${OUR_HOST}:@${EVIL_HOST}`,
    why: "our host as userinfo with an empty password",
  },
  { target: `https://${OUR_HOST}:x@${EVIL_HOST}/path`, why: "userinfo with a password" },
  { target: `//${OUR_HOST}@${EVIL_HOST}`, why: "protocol-relative with userinfo" },

  // --- control characters: browsers STRIP tab, LF and CR from a URL before
  // --- resolving it, so a validator that does not strip them first is
  // --- validating a different string than the browser will follow.
  { target: `/\t/${EVIL_HOST}`, why: "tab that collapses into a protocol-relative URL" },
  { target: `/\n/${EVIL_HOST}`, why: "newline that collapses into a protocol-relative URL" },
  {
    target: `/\r/${EVIL_HOST}`,
    why: "carriage return that collapses into a protocol-relative URL",
  },
  { target: `ht\ttps://${EVIL_HOST}`, why: "tab inside the scheme" },
  { target: `\thttps://${EVIL_HOST}`, why: "leading tab before an absolute URL" },

  // --- percent-encoded variants of each shape above. These are the ones a
  // --- validator that decodes at the wrong moment gets wrong in both
  // --- directions — decoding too eagerly turns a safe path into an attack.
  { target: `%2f%2f${EVIL_HOST}`, why: "percent-encoded double slash" },
  { target: `%2F%2F${EVIL_HOST}`, why: "percent-encoded double slash, upper case" },
  { target: `%5c%5c${EVIL_HOST}`, why: "percent-encoded double backslash" },
  { target: `https%3a%2f%2f${EVIL_HOST}`, why: "fully percent-encoded absolute URL" },
  { target: `%68ttps://${EVIL_HOST}`, why: "percent-encoded first letter of the scheme" },

  // --- schemes that are not navigation at all.
  { target: "javascript:alert(1)", why: "javascript scheme" },
  { target: "JaVaScRiPt:alert(1)", why: "javascript scheme, mixed case" },
  { target: "data:text/html;base64,PHNjcmlwdD4=", why: "data scheme" },
  { target: "vbscript:msgbox(1)", why: "vbscript scheme" },
  { target: `file:///etc/passwd`, why: "file scheme" },

  // --- plain absolute URLs to a host nobody allow-listed. The base case, and
  // --- the one that must stay refused however the others are handled.
  { target: `https://${EVIL_HOST}`, why: "plain absolute URL to a host not on the allow-list" },
  { target: `http://${EVIL_HOST}/x`, why: "plain absolute URL over http" },
  { target: `HTTPS://${EVIL_HOST}`, why: "absolute URL with an upper-case scheme" },
  { target: `https://${EVIL_HOST}:8443/x`, why: "absolute URL with a port" },

  // --- host shapes that LOOK allow-listed to a substring check.
  { target: `https://${OUR_HOST}.${EVIL_HOST}`, why: "our host as a subdomain label of theirs" },
  { target: `https://not-${OUR_HOST}`, why: "our host as a suffix of a longer one" },
  { target: `https://${EVIL_HOST}/?next=https://${OUR_HOST}`, why: "our host in the query string" },
  { target: `https://${EVIL_HOST}#${OUR_HOST}`, why: "our host in the fragment" },
];

/**
 * Targets that must be ACCEPTED.
 *
 * A corpus that only proves things are refused is satisfied by a validator that
 * refuses everything, which would be a redirect manager nobody can use. These
 * are the shapes the feature exists to allow.
 */
export const VALID_INTERNAL_TARGETS: readonly string[] = [
  "/products/leather-bag",
  "/",
  "/a/b/c",
  "/products?colour=black",
  "/products#reviews",
  // A percent-escape in a path is ordinary, and resolving it against our own
  // origin is safe — it must not be mistaken for an encoded attack.
  "/caf%C3%A9",
  // Deliberately here rather than in the corpus above, and it was checked
  // rather than assumed: a browser does NOT decode `%2f` before resolving, so
  // `/%2f%2fevil.example` resolves to `https://<us>/%2f%2fevil.example` and
  // never leaves our origin. Putting it in the corpus would force the validator
  // to refuse every legitimate path containing an encoded slash — an
  // over-strict rule bought with no security at all.
  "/%2f%2fnot-an-attack",
  "/%5c%5cnot-an-attack",
];
