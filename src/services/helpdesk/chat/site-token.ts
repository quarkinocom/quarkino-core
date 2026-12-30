import { createVerifier } from "fast-jwt";
import { decryptSecret } from "../../../lib/crypto/secret-box.js";
import { findSealedWidgetJwtSecret } from "../../../repositories/helpdesk/chat.repository.js";
import { isEmailShaped } from "../../../utils/email.js";

/**
 * A host application's word for its own user (#183 D9, shared-foundations §6):
 * the `jwt` identity mode's token, verified.
 *
 * A widget in `jwt` mode is embedded in a site that has its own sign-in. The
 * site's backend signs a short-lived token for the person signed in there,
 * with the widget's signing secret (made by `rotate-secret`, sealed on the
 * row), and the widget presents it in `X-Helpdesk-Visitor` on every call, in
 * place of a visitor token. The token names the site's user, never an account
 * of this instance: nothing here reads `users`, and an email in it links
 * nothing.
 *
 * ## What a token must be (the D2 security review's rule 5)
 *
 * - **HS256 and nothing else.** The verifier is built with `algorithms:
 *   ["HS256"]` and the header is checked again: `none`, `HS512`, `RS256` (a
 *   public key passed off as an HMAC secret) are refused.
 * - **An expiry, never far ahead.** `exp` is required; one more than
 *   {@link SITE_TOKEN_MAX_LIFETIME_SECONDS} ahead (beyond the clock
 *   tolerance) is refused, so a token cannot be minted to last. `iat`, when
 *   given, may not be in the future, nor further from `exp` than the same
 *   bound; `nbf`, when given, must have passed.
 * - **An audience naming the widget.** `aud` is required and must be exactly
 *   the widget's public key, as one string: a token for widget A is refused
 *   at widget B, even of the same organisation and with the same secret.
 * - **A subject.** `sub`, the site's id for its user, 1 to
 *   {@link SITE_USER_ID_MAX} characters.
 * - **The current secret only.** The secret is read at each call; after a
 *   rotation a token signed with the previous one fails its signature. There
 *   is no grace window (D2's rotate-secret says so).
 *
 * Every failure is the same `null`, and the caller answers the same 401 for
 * it as for an unknown visitor token: a missing secret, a switched-off
 * widget, a secret that will not open, a bad signature and a wrong claim are
 * not told apart. Nothing here logs the token or the secret.
 *
 * ## The key
 *
 * The secret `rotate-secret` answers is a 43-character string, and the host
 * signs with that string's bytes as they are (UTF-8), not base64url-decoded.
 * That is what every JWT library does with a string secret, so the host's
 * code is `sign(claims, secret, "HS256")` and nothing more.
 *
 * ## No `jti` replay guard
 *
 * The design (shared-foundations §6) proposed a single-use `jti`. The token is
 * instead presented on every call while it lives, as Intercom's messenger JWT
 * is, so a single-use guard would refuse the second call. What bounds a
 * stolen token is its lifetime: ten minutes at most. The decision and its
 * sources: `docs/helpdesk/widget-identity.md`.
 */

/** The longest a site token may live: ten minutes (shared-foundations §6). */
export const SITE_TOKEN_MAX_LIFETIME_SECONDS = 600;
/** How far two clocks may disagree. */
export const SITE_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;
/** Longer than any honest token: refused before anything is decoded. */
export const SITE_TOKEN_MAX_LENGTH = 4096;
/** A site user's id: Zendesk's `external_id` bound. */
export const SITE_USER_ID_MAX = 255;
const NAME_MAX = 120;
const EMAIL_MAX = 254;

/** Three base64url parts: what a compact JWS looks like. A visitor token never does. */
const JWS_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

/** Whether the header carries a signed token rather than a visitor token. */
export function looksSigned(token: unknown): token is string {
  return (
    typeof token === "string" && token.length <= SITE_TOKEN_MAX_LENGTH && JWS_SHAPE.test(token)
  );
}

/** The site's user, as its token says. */
export interface SiteUser {
  /** The site's own id for them (`sub`). */
  externalId: string;
  name?: string;
  email?: string;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The claims a verified token's payload must hold, beyond what the verifier checked; null otherwise. */
function siteUserOf(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  audience: string,
  nowSeconds: number,
): SiteUser | null {
  if (header.alg !== "HS256") return null;
  const { aud, sub, exp, iat } = payload;
  if (typeof aud !== "string" || aud !== audience) return null;
  if (!isNumber(exp)) return null;
  const tolerance = SITE_TOKEN_CLOCK_TOLERANCE_SECONDS;
  if (exp > nowSeconds + SITE_TOKEN_MAX_LIFETIME_SECONDS + tolerance) return null;
  if (iat !== undefined) {
    if (!isNumber(iat) || iat > nowSeconds + tolerance) return null;
    if (exp - iat > SITE_TOKEN_MAX_LIFETIME_SECONDS) return null;
  }
  if (typeof sub !== "string") return null;
  const externalId = sub.trim();
  if (externalId === "" || externalId.length > SITE_USER_ID_MAX) return null;

  const user: SiteUser = { externalId };
  if (typeof payload.name === "string" && payload.name.trim() !== "") {
    user.name = payload.name.trim().slice(0, NAME_MAX);
  }
  if (
    typeof payload.email === "string" &&
    payload.email.length <= EMAIL_MAX &&
    isEmailShaped(payload.email.trim())
  ) {
    user.email = payload.email.trim().toLowerCase();
  }
  return user;
}

/**
 * Verify `token` against `secret` for the widget whose public key is
 * `audience`; the site user it names, or null for every refusal alike.
 */
export function verifySiteToken(
  token: string,
  secret: string,
  audience: string,
  now: Date = new Date(),
): SiteUser | null {
  if (!looksSigned(token) || secret === "") return null;
  try {
    const verify = createVerifier({
      key: secret,
      algorithms: ["HS256"],
      requiredClaims: ["exp", "aud", "sub"],
      allowedAud: audience,
      clockTimestamp: now.getTime(),
      clockTolerance: SITE_TOKEN_CLOCK_TOLERANCE_SECONDS * 1000,
      complete: true,
      cache: false,
    });
    const decoded = verify(token) as {
      header: Record<string, unknown>;
      payload: Record<string, unknown>;
    };
    return siteUserOf(decoded.header, decoded.payload, audience, now.getTime() / 1000);
  } catch {
    return null;
  }
}

/**
 * The site user a widget's token names, with the widget's current secret; null
 * when the widget has no secret, its envelope will not open, or the token is
 * refused.
 */
export async function siteUserAt(
  widget: { id: string; key: string },
  token: string,
  now: Date = new Date(),
): Promise<SiteUser | null> {
  const sealed = await findSealedWidgetJwtSecret(widget.id);
  if (sealed === null) return null;
  let secret: string;
  try {
    secret = decryptSecret(sealed);
  } catch {
    return null;
  }
  return verifySiteToken(token, secret, widget.key, now);
}
