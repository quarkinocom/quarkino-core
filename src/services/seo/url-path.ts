/**
 * One normalisation of a request path, shared by everything in M47 that keys on
 * one (T47.1a, T47.1b).
 *
 * It lives in its own module rather than inside the not-found collector because
 * the collector and the redirect table have to agree: an operator turns a
 * collected 404 into a redirect in one action (T47.1b AC5), and if the two
 * normalised the path differently that redirect would be created for a path
 * that never arrives. Two implementations that agree today are two that drift.
 *
 * ## The rules, and why each one
 *
 * | Rule | Why |
 * | --- | --- |
 * | the query string is DROPPED | `?utm_source=…` is the single biggest source of false cardinality. A dead link is dead whatever is appended to it, and keeping the query would turn one broken URL into one row per campaign. |
 * | the fragment is dropped | it never reaches the server anyway; stripping it makes an operator-typed source behave like a real request. |
 * | percent-escapes are decoded once | `/caf%C3%A9` and `/café` are the same dead link. Decoded ONCE, never in a loop: `%2525` decoding to `%` would let a crafted path normalise onto a different one. |
 * | repeated slashes collapse | `//foo` and `/foo` are the same path to every router, and `//evil.example` is a protocol-relative URL — see `redirect-target.ts`. |
 * | a trailing slash is removed | `/foo/` and `/foo` are one page. The root stays `/`. |
 * | it is lower-cased | the web treats a path as case-sensitive and humans do not; the aggregate an operator reads should say "this link is broken", not say it three times. |
 * | it is truncated | a path is a key here, and an unbounded key is an unbounded index entry. |
 *
 * Lower-casing is the one rule with a cost worth naming: an instance whose
 * content genuinely distinguishes `/Foo` from `/foo` would see the two
 * aggregated. That instance has a bigger problem than this table, and the
 * alternative — a queue listing the same broken link once per capitalisation a
 * crawler invented — is worse for the job the queue exists to do.
 */

/** How long a stored path may be. Longer arrives truncated, never rejected. */
export const MAX_PATH_LENGTH = 512;

/**
 * Normalise a raw request URL to the key everything in M47 stores.
 *
 * Returns `null` for input that is not a path worth keying on at all — empty,
 * or an absolute URL, which is what an open-redirect probe looks like when it
 * arrives in a field that expects a path.
 */
export function normalisePath(raw: string): string | null {
  if (typeof raw !== "string") return null;

  // Query and fragment first: everything after is about the path alone.
  let path = raw.split("#")[0]!.split("?")[0]!.trim();
  if (!path) return null;

  // An absolute URL is not a path. It is rejected rather than coerced, because
  // guessing which part of `https://evil.example/foo` the author meant is
  // exactly the guess that makes an open redirector.
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null;

  path = decodeOnce(path);

  // Collapse `//` → `/` before the leading slash is added, so a
  // protocol-relative `//evil.example/x` becomes the path `/evil.example/x`
  // rather than surviving as one.
  path = path.replace(/\/{2,}/g, "/");
  if (!path.startsWith("/")) path = `/${path}`;

  // Trailing slash goes, except on the root — `/` is a path and `` is not.
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (!path) path = "/";

  path = path.toLowerCase();

  return path.length > MAX_PATH_LENGTH ? path.slice(0, MAX_PATH_LENGTH) : path;
}

/**
 * Percent-decode exactly once, and never throw.
 *
 * `decodeURIComponent` rejects a lone `%` or a truncated escape, which a
 * scanner sends constantly. A malformed escape is left as written rather than
 * discarding the path: the operator still needs to see the URL somebody linked.
 */
function decodeOnce(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
