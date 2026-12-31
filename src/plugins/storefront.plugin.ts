import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError } from "../utils/app-error.js";
import { appendVary } from "../utils/vary.js";
import {
  STOREFRONT_KEY_HEADER,
  resolveStorefrontKey,
  type ResolvedStorefront,
} from "../services/organization/storefront-key.service.js";

declare module "fastify" {
  interface FastifyRequest {
    /**
     * The organisation a public request declared with `x-storefront-key`
     * (#1106), or null when it sent none. Set once, here; no handler reads the
     * header itself. Null is today's behaviour: root for writes, no narrowing
     * for reads.
     */
    storefront: ResolvedStorefront | null;
  }
}

/**
 * The route prefixes that never consult a storefront (#1106).
 *
 * 🔒 The key names a storefront and grants nothing, so it has no business on a
 * surface that acts as somebody. The back office acts as `X-Organization`, and
 * an account (`/me`, `/auth`) is a person's across every shop. Neither reads the
 * key, and neither refuses a wrong one: a storefront that sends its key on
 * every call must not break its own sign-in. A public file (`/media`) is one file
 * whichever shop's page shows it.
 */
const NOT_A_STOREFRONT = [
  "/admin",
  "/me",
  "/auth",
  "/webhooks",
  "/health",
  "/docs",
  "/media",
] as const;

/**
 * The few `/me` reads that DO name a shop (F-445): running a kept search lists
 * entries, and on an organisation's site it must list that organisation's, with
 * that site's links. The key still grants nothing: it only narrows what the
 * person may already read.
 */
const ACCOUNT_READS_ON_A_STOREFRONT: ReadonlySet<string> = new Set(["/me/saved-searches/:id/run"]);

/** Whether a registered route URL is one that consults the storefront key. */
export function consultsStorefront(routeUrl: string | undefined): boolean {
  if (routeUrl === undefined) return false;
  if (ACCOUNT_READS_ON_A_STOREFRONT.has(routeUrl)) return true;
  return !NOT_A_STOREFRONT.some(
    (prefix) => routeUrl === prefix || routeUrl.startsWith(`${prefix}/`),
  );
}

function sentKey(request: FastifyRequest): string | undefined {
  const raw = request.headers[STOREFRONT_KEY_HEADER];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value ? value : undefined;
}

/**
 * Resolves `x-storefront-key` once per request (#1106).
 *
 * An instance-level `onRequest`, so an unknown key is refused before the body
 * is parsed and before any route's own work. The refusal is the same for a key
 * that never existed, one that was revoked, and one whose organisation is not
 * active: `400 storefront.unknown_key`, and never a fall back to root.
 */
export default fp(function storefrontPlugin(fastify: FastifyInstance) {
  fastify.decorateRequest("storefront", null);

  fastify.addHook("onRequest", async (request: FastifyRequest) => {
    if (!consultsStorefront(request.routeOptions?.url)) return;
    const key = sentKey(request);
    if (key === undefined) return;
    const resolved = await resolveStorefrontKey(key);
    if (!resolved) throw new BadRequestError({ messageKey: "storefront.unknown_key" });
    request.storefront = resolved;
  });

  // A public answer can now differ by the key a request sent, so a shared cache
  // in front of the API must key on it, as it keys on the language.
  fastify.addHook(
    "onSend",
    async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (consultsStorefront(request.routeOptions?.url)) appendVary(reply, "X-Storefront-Key");
      return payload;
    },
  );
});
