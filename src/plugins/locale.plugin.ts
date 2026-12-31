import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../i18n/request-locale.js";
import { appendVary } from "../utils/vary.js";
import { setRequestLocale } from "../lib/request-context.js";

declare module "fastify" {
  interface FastifyContextConfig {
    /** The answer is one file for every reader: it names no language and varies by none. */
    sharedFile?: boolean;
  }
}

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
  // Once the guards have run (they are `onRequest`), so the signed-in reader's
  // own language counts: kept in the request's context for text made from a
  // catalogue key where no request is in scope, an order event's (#312). The
  // same memoized negotiation the hook below reads, so nothing is asked twice.
  fastify.addHook("preHandler", async (request: FastifyRequest) => {
    setRequestLocale(await resolveRequestLocale(request));
  });

  fastify.addHook(
    "onSend",
    async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      // A picture's bytes are the same in every language, and a shared cache would
      // keep one copy per `Accept-Language`. Its refusal is text, and still varies.
      if (request.routeOptions.config?.sharedFile === true && reply.statusCode < 400)
        return payload;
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
