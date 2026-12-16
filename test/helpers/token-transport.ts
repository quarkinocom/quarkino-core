import { expect } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

/**
 * Token transport (M80 T80.11), as every sign-in path must answer it.
 *
 * The two assertions are a pair, and each sign-in endpoint's test makes both:
 * under `X-Session-Transport: token` the session is in the body and no cookie
 * is set; without the header it is in the cookies and no token is in the body.
 * One helper, so "no cookie" means the same thing on all four paths.
 */

/** The headers of a client that keeps its own tokens. */
export const TOKEN_TRANSPORT = { "x-session-transport": "token" } as const;

const TOKEN_FIELDS = [
  "accessToken",
  "refreshToken",
  "expiresInSeconds",
  "refreshExpiresInSeconds",
  "stepUpToken",
  "stepUpExpiresInSeconds",
] as const;

/** `Authorization: Bearer`, ready to spread into `headers`. */
export function bearer(accessToken: string): { authorization: string } {
  return { authorization: `Bearer ${accessToken}` };
}

export interface TokenSession {
  accessToken: string;
  refreshToken: string;
  stepUpToken: string;
}

/**
 * The answer is a token session: tokens in the body, NO `Set-Cookie` of any
 * name, uncacheable, and the access token authenticates as `email`.
 */
export async function expectTokenSession(
  app: FastifyInstance,
  res: LightMyRequestResponse,
  email: string,
): Promise<TokenSession> {
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  expect(res.headers["set-cookie"], "token transport set a cookie").toBeUndefined();
  expect(res.headers["cache-control"]).toContain("no-store");

  const body = res.json<Record<string, unknown>>();
  expect(typeof body.accessToken).toBe("string");
  expect(typeof body.refreshToken).toBe("string");
  expect(body.expiresInSeconds).toBeGreaterThan(0);
  expect(body.refreshExpiresInSeconds).toBeGreaterThan(body.expiresInSeconds as number);
  expect(typeof body.stepUpToken).toBe("string");
  expect(body.stepUpExpiresInSeconds).toBeGreaterThan(0);

  const me = await app.inject({
    method: "GET",
    url: "/auth/me",
    headers: bearer(body.accessToken as string),
  });
  expect(me.statusCode, "the answered access token did not authenticate").toBe(200);
  expect(me.json().user.email).toBe(email);

  return {
    accessToken: body.accessToken as string,
    refreshToken: body.refreshToken as string,
    stepUpToken: body.stepUpToken as string,
  };
}

/** The answer is a cookie session: the cookies are set and NO token is in the body. */
export function expectCookieSession(res: LightMyRequestResponse): void {
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const names = res.cookies.map((cookie) => cookie.name);
  expect(names).toContain("access_token");
  expect(names).toContain("refresh_token");
  const body = res.json<Record<string, unknown>>();
  for (const field of TOKEN_FIELDS) {
    expect(body[field], `a cookie session answered \`${field}\` in its body`).toBeUndefined();
  }
}
