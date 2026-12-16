import type { FastifyReply } from "fastify";
import type { EnvConfig } from "../config/env.schema.js";

interface AuthCookiePayload {
  accessToken: string;
  accessTokenMaxAgeSeconds: number;
  refreshToken: string;
  refreshTokenMaxAgeSeconds: number;
}

/**
 * SameSite comes from config (COOKIE_SAMESITE):
 *  - "lax" (default): frontend and API must be same-site (same registrable
 *    domain). Best default for production where both live under one domain.
 *  - "none": lets a cross-site frontend (a different registrable domain, e.g. a
 *    *.run.app preview) send the cookie. The browser then REQUIRES Secure, so we
 *    force it on — meaning the API must be served over HTTPS.
 *
 * (Note: even with "none", strict-privacy browsers like Safari may still block
 * third-party cookies; Chrome allows them for now.)
 */
function cookieBase(config: EnvConfig) {
  const sameSite = config.COOKIE_SAMESITE;
  const secure = config.NODE_ENV === "production" || sameSite === "none";
  return { httpOnly: true, secure, sameSite, domain: config.COOKIE_DOMAIN } as const;
}

/**
 * Access token: Path=/ because every API route needs to be able to read it.
 * Refresh token: Path=/auth — only the auth endpoints (refresh, logout,
 * logout-all) ever need it, so it never rides along on the Cookie header of
 * unrelated requests, shrinking the blast radius if some other route or a
 * dependency ever logs headers carelessly.
 */
export function setAuthCookies(
  reply: FastifyReply,
  config: EnvConfig,
  tokens: AuthCookiePayload,
): void {
  const base = cookieBase(config);

  reply.setCookie("access_token", tokens.accessToken, {
    ...base,
    path: "/",
    maxAge: tokens.accessTokenMaxAgeSeconds,
  });

  reply.setCookie("refresh_token", tokens.refreshToken, {
    ...base,
    path: "/auth",
    maxAge: tokens.refreshTokenMaxAgeSeconds,
  });
}

/**
 * Replace ONLY the access cookie (M34 T34.1b).
 *
 * An impersonation swaps who the request acts as without touching the
 * operator's refresh cookie — that one lives at `/auth`, proves who they really
 * are, and is what hands them their own session back when the visit ends. The
 * policy stays here rather than at the call site so there is one description of
 * how an auth cookie is set.
 */
export function setAccessCookie(
  reply: FastifyReply,
  config: EnvConfig,
  accessToken: string,
  maxAgeSeconds: number,
): void {
  reply.setCookie("access_token", accessToken, {
    ...cookieBase(config),
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearAuthCookies(reply: FastifyReply, config: EnvConfig): void {
  const { sameSite, secure } = cookieBase(config);
  // Match sameSite/secure so browsers reliably clear a SameSite=None cookie.
  reply.clearCookie("access_token", { path: "/", domain: config.COOKIE_DOMAIN, sameSite, secure });
  reply.clearCookie("refresh_token", {
    path: "/auth",
    domain: config.COOKIE_DOMAIN,
    sameSite,
    secure,
  });
}

// --- trusted-device cookie (M20 T20.10) ------------------------------------

export const TRUSTED_DEVICE_COOKIE = "trusted_device";

/**
 * "Remember this browser" cookie. SameSite=Strict (stronger than the login
 * cookies) so it never rides a cross-site navigation, HttpOnly, and Path=/ so
 * both the admin and customer login endpoints can read it. The value is an
 * opaque CSPRNG token stored only as a hash — it can only ever skip the SECOND
 * factor, never authenticate on its own.
 */
export function setTrustedDeviceCookie(
  reply: FastifyReply,
  config: EnvConfig,
  token: string,
  maxAgeSeconds: number,
): void {
  reply.setCookie(TRUSTED_DEVICE_COOKIE, token, {
    httpOnly: true,
    secure: config.NODE_ENV === "production" || config.COOKIE_SAMESITE === "none",
    sameSite: "strict",
    domain: config.COOKIE_DOMAIN,
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

// --- step-up (recent re-auth) cookie (M20 T20.11) --------------------------

export const STEP_UP_COOKIE = "step_up";

/**
 * The short-lived "recent re-authentication" cookie. HttpOnly + SameSite=Strict;
 * Path=/ so the admin write surface and `/me/security/step-up` both see it. The
 * value is a purpose-scoped JWT that can never authenticate on its own.
 */
export function setStepUpCookie(
  reply: FastifyReply,
  config: EnvConfig,
  token: string,
  maxAgeSeconds: number,
): void {
  reply.setCookie(STEP_UP_COOKIE, token, {
    httpOnly: true,
    secure: config.NODE_ENV === "production" || config.COOKIE_SAMESITE === "none",
    sameSite: "strict",
    domain: config.COOKIE_DOMAIN,
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

// --- guest cart cookie -----------------------------------------------------

export const CART_TOKEN_COOKIE = "cart_token";
const CART_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days — a guest bag lingers

/**
 * The guest-cart cookie for one storefront (#1106).
 *
 * The cookie belongs to the API's domain, and every storefront calling that
 * API shares it. With one name for every shop, a guest browsing a second shop
 * would overwrite the first shop's basket token. So each organisation has its
 * own name: root keeps `cart_token`, which is what every request meant before
 * storefronts, and any other shop's is suffixed with its organisation key.
 * That key is public already (it is what `X-Organization` carries) and is safe
 * in a cookie name.
 */
export function cartCookieName(storefront: { isRoot: boolean; organizationKey: string } | null) {
  return storefront === null || storefront.isRoot
    ? CART_TOKEN_COOKIE
    : `${CART_TOKEN_COOKIE}-${storefront.organizationKey}`;
}

/** Sets the HttpOnly guest-cart cookie (Path=/ so every /cart route reads it). */
export function setCartCookie(
  reply: FastifyReply,
  config: EnvConfig,
  token: string,
  name: string = CART_TOKEN_COOKIE,
): void {
  reply.setCookie(name, token, {
    ...cookieBase(config),
    path: "/",
    maxAge: CART_TOKEN_MAX_AGE_SECONDS,
  });
}

export function clearCartCookie(
  reply: FastifyReply,
  config: EnvConfig,
  name: string = CART_TOKEN_COOKIE,
): void {
  const { sameSite, secure } = cookieBase(config);
  reply.clearCookie(name, {
    path: "/",
    domain: config.COOKIE_DOMAIN,
    sameSite,
    secure,
  });
}
