import type { FastifyRequest } from "fastify";
import { ForbiddenError, type AppError } from "../../utils/app-error.js";
import { judgeClientKey, refusalError, type AuthenticatedClient } from "./authenticate.js";
import { defineClientScope } from "./define.js";
import { rateLimitAddress } from "../security/rate-limit-address.js";

/**
 * A server that reads the public storefront for many people (#286): a
 * storefront's own server rendering pages, a cache filling itself. Every
 * request it makes comes from its one address, so the anonymous limit, keyed
 * by address, counts all of its visitors as one caller.
 *
 * It sends a service client's key in `X-Service-Key`, and its public reads are
 * counted against the client instead of the address, at a higher number. It is
 * still counted: no key buys an exemption. The key gives no other access: it
 * is read only by the limiter, on an anonymous `GET` or `HEAD` with no limit
 * of its own, and is never `request.client` (what a `/service` route checks)
 * or the request's actor. On any other route the header is not read at all.
 *
 * Not `Authorization`: a storefront's server forwards its visitor's session,
 * and a key beside it must not take the session's place, or be taken for it.
 */
export const SERVICE_KEY_HEADER = "x-service-key";

/** The scope a client needs for its public reads to be counted against it. */
export const PUBLIC_READ_SCOPE = defineClientScope({
  key: "kernel:public_read",
  label: "Public reads, counted as this client",
  description:
    "Its anonymous GET and HEAD requests are counted against this client, at its own rate " +
    "(or 300 a minute per route), instead of against the address they come from. For a " +
    "storefront's server that reads for many visitors from one address. It grants nothing " +
    "else: no route a visitor could not already read.",
});

/**
 * The service bucket's number per route, where the client sets none. Never
 * below the anonymous ceiling: an instance that raised `RATE_LIMIT_MAX` past
 * it would otherwise have made the key cost its holder requests.
 */
export const SERVICE_READ_MAX = 300;

declare module "fastify" {
  interface FastifyRequest {
    /** The client whose public reads this request is counted against (#286). Read by the limiter only. */
    serviceReader?: AuthenticatedClient;
    /** A key that was sent and refused: answered after the request was counted by address. */
    serviceKeyRefusal?: AppError;
  }
}

/**
 * The client a request's `X-Service-Key` proves, or the refusal, or nothing
 * where no key was sent. Asked once per request: the limiter's key and its
 * number both read it.
 */
const judged = new WeakMap<FastifyRequest, Promise<void>>();

export function judgeServiceReader(request: FastifyRequest): Promise<void> {
  const header = request.headers[SERVICE_KEY_HEADER];
  // A request without the header costs nothing: no lookup, no hash.
  if (header === undefined) return Promise.resolve();
  let pending = judged.get(request);
  if (!pending) {
    pending = judge(request, header);
    judged.set(request, pending);
  }
  return pending;
}

async function judge(request: FastifyRequest, header: string | string[]): Promise<void> {
  // Sent twice is not a key; refused as a malformed one is.
  const presented = typeof header === "string" ? header.trim() : "";
  const verdict = await judgeClientKey(presented, request.ip);
  if (!verdict.ok) {
    request.log.warn(
      { keyPrefix: verdict.keyPrefix, refusal: verdict.refusal },
      "service read key refused",
    );
    request.serviceKeyRefusal = refusalError(verdict.refusal);
    return;
  }
  if (!verdict.client.scopes.includes(PUBLIC_READ_SCOPE.key)) {
    request.serviceKeyRefusal = new ForbiddenError({
      messageKey: "client.scope_required",
      params: { scope: PUBLIC_READ_SCOPE.key },
    });
    return;
  }
  request.serviceReader = verdict.client;
}

/** The limiter's key for an eligible route: the client's, or the address's (a refused key included). */
export async function serviceAwareKey(request: FastifyRequest): Promise<string> {
  await judgeServiceReader(request);
  return request.serviceReader
    ? `client:${request.serviceReader.id}`
    : `ip:${rateLimitAddress(request.ip)}`;
}

/** The limiter's number for an eligible route. */
export function serviceAwareMax(anonymous: number): (request: FastifyRequest) => number {
  return (request) =>
    request.serviceReader
      ? (request.serviceReader.ratePerMinute ?? Math.max(SERVICE_READ_MAX, anonymous))
      : anonymous;
}
