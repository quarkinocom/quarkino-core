import type { FastifyReply, FastifyRequest } from "fastify";
import type { EnvConfig } from "../config/env.schema.js";
import { currentSessionOrigin, setRequestSessionOrigin } from "../lib/request-context.js";
import { setAuthCookies } from "./cookies.js";

/**
 * How a session's tokens travel (M80 T80.11).
 *
 * A browser is handed its session as HttpOnly cookies and never sees a token.
 * A client that is not a browser has nowhere to keep a cookie and a keystore
 * to keep a token in: it says so with `X-Session-Transport: token`, and is
 * handed the tokens in the body and no cookie. One session has one transport,
 * from the sign-in that opened it to the logout that ends it.
 */

export type SessionTransport = "cookie" | "token";

export const SESSION_TRANSPORT_HEADER = "x-session-transport";
export const DEVICE_ID_HEADER = "x-device-id";
/** Where a token-transport client presents the step-up proof a browser holds as a cookie. */
export const STEP_UP_TOKEN_HEADER = "x-step-up-token";

/**
 * What a device id may be: 8 to 128 of letters, digits, `.`, `_`, `:`, `-`.
 * Wide enough for a UUID or a platform's installation id, and nothing that
 * needs escaping where the session list shows it.
 */
const DEVICE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** The transport this request asked for. Anything but `token` is a browser. */
export function sessionTransportOf(request: FastifyRequest): SessionTransport {
  const value = request.headers[SESSION_TRANSPORT_HEADER];
  return typeof value === "string" && value.trim().toLowerCase() === "token" ? "token" : "cookie";
}

/** The device id the client sent, or undefined when it sent none or one that is not an id. */
export function deviceIdOf(request: FastifyRequest): string | undefined {
  const value = request.headers[DEVICE_ID_HEADER];
  return typeof value === "string" && DEVICE_ID.test(value) ? value : undefined;
}

/**
 * Let this request choose its session's transport.
 *
 * Called by the handlers that hand a session out, and by no other: a route
 * that does not call it issues a cookie session whatever the header says, so a
 * sign-in path added later cannot put tokens in a body by accident.
 */
export function acceptSessionTransport(request: FastifyRequest): SessionTransport {
  const transport = sessionTransportOf(request);
  setRequestSessionOrigin({ transport, deviceId: deviceIdOf(request) });
  return transport;
}

/** The tokens of a session, as they are answered under token transport. */
export interface TokenSessionBody {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  refreshExpiresInSeconds: number;
}

interface IssuedTokens {
  accessToken: string;
  accessTokenMaxAgeSeconds: number;
  refreshToken: string;
  refreshTokenMaxAgeSeconds: number;
}

/**
 * Hand a session to the client the way it asked for it: as cookies and an
 * empty object, or as no cookie and the tokens to put in the body.
 *
 * One function, so no handler can do both.
 */
export function deliverSession(
  reply: FastifyReply,
  config: EnvConfig,
  tokens: IssuedTokens,
): TokenSessionBody | Record<string, never> {
  if (currentSessionOrigin().transport !== "token") {
    setAuthCookies(reply, config, tokens);
    return {};
  }
  // The body now carries credentials: nothing between the server and the
  // client may keep it.
  void reply.header("cache-control", "private, no-store");
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresInSeconds: tokens.accessTokenMaxAgeSeconds,
    refreshExpiresInSeconds: tokens.refreshTokenMaxAgeSeconds,
  };
}
