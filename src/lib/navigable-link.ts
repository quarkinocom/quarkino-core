/**
 * Whether a link an author typed may be followed at all (M47 T47.1b, wave 7
 * #939; the kernel's since M76 T76.2).
 *
 * ONE rule, for every surface that stores a link somebody will click: content's
 * redirects, short links and menu items (`services/seo/redirect-target.ts`,
 * which names the refusals in its own words) and the kernel's `url` field type,
 * which every surface's forms use. A second implementation of this check would
 * be a second chance to get it wrong, and the fourth partial copy is how #939
 * happened. It lives in the kernel because a field type is the kernel's and
 * needs it; the refusals are therefore plain reasons, not message keys, and a
 * surface that shows one to an operator translates it into its own vocabulary
 * (exception translation: Bloch, _Effective Java_, item 73).
 *
 * ## Two questions, not one
 *
 *   - **Is this navigable at all?** Scheme, userinfo, control characters, the
 *     protocol-relative shapes. Every surface asks this and the answer is the
 *     same everywhere. `javascript:` is never a link.
 *   - **May it leave for THAT host?** Only a surface that sends a visitor away
 *     from a URL on our own domain asks it (a redirect, a short link), since an
 *     unconstrained one is an open redirector. A menu item or a field's link is
 *     visible to the person clicking it, and linking out is the whole feature.
 *
 * So `allowedHosts: null` means "any host, and every other rule still applies".
 * It does NOT mean "skip validation", and the type is what says so. The
 * allow-list is an allow-list, never a deny-list (OWASP, Unvalidated Redirects
 * and Forwards Cheat Sheet).
 *
 * ## The rule
 *
 * A link is one of exactly two things:
 *
 *   1. **An internal path** — one leading `/`, no scheme, no second slash or
 *      backslash behind it. Resolved by the browser against our own origin, so
 *      it can only ever reach us.
 *   2. **An absolute `http(s)` URL** — parsed, not pattern-matched, with no
 *      userinfo, and on the allow-list when there is one.
 *
 * Everything else is refused. There is no third case and no "looks fine to me"
 * branch, because every published open-redirect bug is a third case somebody
 * added.
 *
 * ## Why parsing beats matching
 *
 * The evasions in `test/fixtures/open-redirect-corpus.ts` all defeat string
 * checks and all collapse under `new URL()`: `https:/\/\evil.example` parses to
 * the host `evil.example`, and `https://ourdomain.example@evil.example` parses
 * to a USERNAME of `ourdomain.example` and that same host. Once the shape is
 * normalised, the allow-list question is a plain string comparison against
 * `hostname` — which is the only field that decides where a browser actually
 * goes.
 *
 * ## Why control characters are stripped BEFORE anything else
 *
 * Browsers remove tab, LF and CR from a URL before resolving it. A validator
 * that does not do the same is validating a different string than the browser
 * will follow: `/\t/evil.example` is a harmless-looking path here and a
 * protocol-relative URL there. Strip first, then decide — the order is the
 * control.
 */

/** How long a stored link may be. */
export const MAX_LINK_LENGTH = 2048;

export type LinkKind = "internal" | "external";

export interface NavigableLink {
  /** The value to store — stripped of what a browser would strip anyway. */
  readonly target: string;
  readonly kind: LinkKind;
  /** The host this reached, when it is external. */
  readonly host: string | null;
}

/** Which rule a link broke. A surface names it in its own words. */
export type LinkRefusal =
  | "empty"
  | "too_long"
  | "malformed"
  | "not_a_path"
  | "scheme_not_allowed"
  | "has_userinfo"
  | "host_not_allowed";

export class LinkRefusedError extends Error {
  constructor(readonly refusal: LinkRefusal) {
    super(refusal);
    this.name = "LinkRefusedError";
  }
}

/** The only schemes a link may navigate to. */
const NAVIGABLE_SCHEMES = new Set(["http:", "https:"]);

/**
 * What a browser removes from a URL before resolving it: tab, LF, CR.
 *
 * Removed here for the same reason, and first — see the note at the top. This
 * is not sanitisation for storage; it is making our string and the browser's
 * string the same string.
 */
const BROWSER_STRIPPED = /[\t\n\r]/g;

/** Anything else in the C0/C1 ranges, plus space and DEL. Never legitimate here. */
// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f]/;

/**
 * Decide whether a link may be stored.
 *
 * Throws `LinkRefusedError` rather than returning a boolean so the caller
 * cannot forget to check — and so the refusal carries WHICH rule it broke,
 * which is what an operator needs in order to fix it.
 *
 * @param raw the author's input
 * @param allowedHosts hostnames an external link may use, already resolved by
 *   the caller; `null` for a surface with no host constraint
 */
export function navigableLink(raw: string, allowedHosts: readonly string[] | null): NavigableLink {
  if (typeof raw !== "string") throw new LinkRefusedError("empty");

  // Strip what a browser strips, THEN trim. Doing it in this order means a
  // link made entirely of tabs is empty rather than "a path".
  const target = raw.replace(BROWSER_STRIPPED, "").trim();
  if (!target) throw new LinkRefusedError("empty");
  if (target.length > MAX_LINK_LENGTH) throw new LinkRefusedError("too_long");
  // A space or a control byte that survived the strip is not a URL anybody
  // typed on purpose.
  if (CONTROL_OR_SPACE.test(target)) throw new LinkRefusedError("malformed");

  if (target.startsWith("/")) return internalPath(target);
  return externalUrl(target, allowedHosts);
}

/**
 * A path on our own origin.
 *
 * The second character decides everything: `/x` is a path, `//x` is a
 * protocol-relative URL to the host `x`, and `/\x` is the same thing to every
 * browser that treats a backslash as a slash. So one leading slash, and the
 * next character may not be another.
 */
function internalPath(target: string): NavigableLink {
  const second = target[1];
  if (second === "/" || second === "\\") throw new LinkRefusedError("not_a_path");
  return { target, kind: "internal", host: null };
}

/**
 * An absolute URL, which must parse, must navigate, and — when the caller
 * supplied an allow-list — must be on it.
 */
function externalUrl(target: string, allowedHosts: readonly string[] | null): NavigableLink {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    // Not a path and not a URL — a bare `evil.example`, a stray backslash
    // shape, a percent-encoded scheme. There is no safe reading of it.
    throw new LinkRefusedError("malformed");
  }

  if (!NAVIGABLE_SCHEMES.has(url.protocol.toLowerCase())) {
    throw new LinkRefusedError("scheme_not_allowed");
  }
  // `https://ourdomain.example@evil.example` goes to `evil.example`. Refused
  // outright rather than ignored, because a link carrying credentials is
  // either an attack or a mistake and neither should be stored.
  if (url.username || url.password) throw new LinkRefusedError("has_userinfo");

  const host = url.hostname.toLowerCase();
  // `null` is the caller saying this surface has no host constraint — see the
  // two-questions note at the top. Every rule above still ran.
  if (allowedHosts !== null && !hostAllowed(host, allowedHosts)) {
    throw new LinkRefusedError("host_not_allowed");
  }
  return { target, kind: "external", host };
}

/**
 * Whether a host is on the allow-list.
 *
 * Exact match, or a subdomain of an entry written with a leading dot
 * (`.example.com` allows `shop.example.com` and `example.com`). Never a
 * substring test: `not-ourdomain.example` and `ourdomain.example.evil.example`
 * both contain the allow-listed host and neither is it.
 */
export function hostAllowed(host: string, allowedHosts: readonly string[]): boolean {
  const candidate = host.toLowerCase();
  return allowedHosts.some((entry) => {
    const allowed = entry.trim().toLowerCase();
    if (!allowed) return false;
    if (allowed.startsWith(".")) {
      const bare = allowed.slice(1);
      return candidate === bare || candidate.endsWith(allowed);
    }
    return candidate === allowed;
  });
}
