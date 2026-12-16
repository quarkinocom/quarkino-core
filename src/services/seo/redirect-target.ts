import {
  hostAllowed,
  LinkRefusedError,
  MAX_LINK_LENGTH,
  navigableLink,
  type LinkKind,
  type LinkRefusal,
  type NavigableLink,
} from "../../lib/navigable-link.js";

/**
 * Where an authored link is allowed to send somebody (M47 T47.1b, wave 7 #939).
 *
 * ONE validator, used by three of content's surfaces. A redirect manager and a
 * short-link manager are the same abuse surface with two names, and an
 * unconstrained one is an open redirector — a phishing primitive hosted on our
 * domain, wearing our TLS certificate, which is exactly what makes it worth
 * finding. T47.2a calls this function and its test drives the same evasion
 * corpus, because a second implementation of this check would be a second
 * chance to get it wrong.
 *
 * 🔴 **A menu item's `href` was the third surface and had no check at all**
 * (#939). `assertLinkShape` asked whether an href was PRESENT and never what it
 * was, so `javascript:alert(document.cookie)` was stored and served verbatim on
 * the public, unauthenticated menu — one-click script execution in the site's
 * own origin, from the site's own navigation bar. It is fixed by calling this
 * module rather than by growing a fourth copy of the question.
 *
 * ## The rule is the kernel's; the words are content's
 *
 * The rule itself — the browser strip, the length, the control characters, the
 * one-leading-slash rule, the parse, the scheme, the userinfo refusal and the
 * host allow-list — is `lib/navigable-link.ts` (M76 T76.2), because the
 * kernel's `url` field type asks the same question and a field type is the
 * kernel's. What stays here is what only these surfaces have: the allow-list
 * setting, and the refusals in the `redirect` namespace an operator reads.
 * The kernel's reason is translated at this boundary, never passed through, so
 * a caller here keeps reading `RedirectTargetError.reason` as a message key.
 */

/** How long a stored target may be. */
export const MAX_TARGET_LENGTH = MAX_LINK_LENGTH;

/** The setting naming the external hosts a target may point at. */
export const REDIRECT_ALLOWED_HOSTS_KEY = "redirect_allowed_hosts";

export type RedirectTargetKind = LinkKind;

export type RedirectTargetVerdict = NavigableLink;

/** Why a target was refused, as a message-catalog key. */
export type RedirectTargetRefusal =
  | "redirect.target_empty"
  | "redirect.target_too_long"
  | "redirect.target_malformed"
  | "redirect.target_not_a_path"
  | "redirect.target_scheme_not_allowed"
  | "redirect.target_has_userinfo"
  | "redirect.target_host_not_allowed";

/** The kernel's reason, in the words this surface's operator reads. One per reason. */
const REFUSAL_KEYS: Readonly<Record<LinkRefusal, RedirectTargetRefusal>> = {
  empty: "redirect.target_empty",
  too_long: "redirect.target_too_long",
  malformed: "redirect.target_malformed",
  not_a_path: "redirect.target_not_a_path",
  scheme_not_allowed: "redirect.target_scheme_not_allowed",
  has_userinfo: "redirect.target_has_userinfo",
  host_not_allowed: "redirect.target_host_not_allowed",
};

export class RedirectTargetError extends Error {
  constructor(readonly reason: RedirectTargetRefusal) {
    super(reason);
    this.name = "RedirectTargetError";
  }
}

/**
 * Decide whether a target may be stored.
 *
 * Throws `RedirectTargetError` rather than returning a boolean so the caller
 * cannot forget to check — and so the refusal carries WHICH rule it broke,
 * which is what an operator needs in order to fix it.
 *
 * @param raw the operator's input
 * @param allowedHosts hostnames an external target may use, already resolved
 *   from the setting and the instance's own origin
 */
export function validateRedirectTarget(
  raw: string,
  allowedHosts: readonly string[],
): RedirectTargetVerdict {
  return navigableTarget(raw, allowedHosts);
}

/**
 * The same decision with the host question made optional.
 *
 * Pass the allow-list for a surface that sends somebody away from our own URL
 * (a redirect, a short link); pass `null` for one where the destination is
 * visible to the person clicking it (a menu item). Everything else is
 * identical, because none of it is about where the link goes.
 */
export function navigableTarget(
  raw: string,
  allowedHosts: readonly string[] | null,
): RedirectTargetVerdict {
  try {
    return navigableLink(raw, allowedHosts);
  } catch (error) {
    if (error instanceof LinkRefusedError) {
      throw new RedirectTargetError(REFUSAL_KEYS[error.refusal]);
    }
    throw error;
  }
}

export { hostAllowed };

/** Split the allow-list setting the way `robots_disallow` splits its paths. */
export function parseAllowedHosts(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return [
    ...new Set(
      raw
        .split(/[\n,]+/)
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** The instance's own host, so a same-origin absolute URL is not "external". */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}
