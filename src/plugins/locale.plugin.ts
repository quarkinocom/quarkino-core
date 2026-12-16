import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../i18n/request-locale.js";
import { appendVary } from "../utils/vary.js";

/**
 * Locale plugin (M27 T27.2). Resolves the request's language once (lazily, so
 * it sees the authenticated principal set by the route's auth guard) and, on the
 * way out, stamps every response — success AND error — with `Content-Language`
 * and adds `Accept-Language` to `Vary` so caches key on it.
 *
 * Resolution is memoized on `request.localeCode` (see `resolveRequestLocale`),
 * so the error handler and this hook share one negotiation. It is a pure
 * read-path concern — it never mutates the body and never fails a response.
 */

export default fp(function localePlugin(fastify: FastifyInstance) {
  fastify.addHook(
    "onSend",
    async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      try {
        const locale = await resolveRequestLocale(request);
        reply.header("content-language", locale);
        appendVary(reply, "Accept-Language");
      } catch {
        // Never let locale stamping break a response.
      }
      return payload;
    },
  );
});
