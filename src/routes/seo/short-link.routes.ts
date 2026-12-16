import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveShortLink } from "../../services/seo/short-link-resolver.js";
import { errorRef } from "../../models/common.schemas.js";
import { shortLinkKeyParamsSchema } from "../../models/seo/short-link.schemas.js";

/**
 * Following a short link (M47 T47.2b).
 *
 * A real route rather than the 404 seam the redirects use, and the difference
 * is deliberate: a short path is a thing we PUBLISH and expect traffic on, so
 * it should be matched by the router rather than found after everything else
 * has failed to match.
 *
 * The handler is given the key and the query string, and nothing else. There is
 * still no address, no user agent and no session in scope for the counter to
 * store even by accident, which is a stronger guarantee than a rule saying not
 * to — and the query string is bounded by `readUtmParams` reading five keys out
 * of it rather than by this file promising to be careful (M65 T65.3).
 */
export default function shortLinkRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { key: string }; Querystring: Record<string, unknown> }>(
    "/:key",
    {
      schema: {
        tags: ["short-links"],
        summary: "Follow a short link",
        operationId: "followShortLink",
        description:
          "Always a 302, never a 301: a cached permanent redirect would make an expiry " +
          "unenforceable and would stop the click count counting after each browser's first " +
          "visit. Every refusal is the same 404 — a disabled link, an expired one, a deleted " +
          "target and a key that never existed are indistinguishable, because telling them " +
          "apart is how a key space gets enumerated.",
        params: shortLinkKeyParamsSchema,
        response: { 302: { type: "null" }, 400: errorRef, 404: errorRef },
      },
    },
    async (
      request: FastifyRequest<{ Params: { key: string }; Querystring: Record<string, unknown> }>,
      reply: FastifyReply,
    ) => {
      // The query travels, and it is deliberately NOT declared in the schema
      // above. A short link is shared into the wild and comes back carrying
      // whatever a mail client, an ad network or a chat app appended; a schema
      // refusing unknown properties would turn `?fbclid=…` into a 400 on a link
      // that works everywhere else. `readUtmParams` is the bound instead — it
      // reads five keys and looks at nothing else (M65 T65.3).
      const resolved = await resolveShortLink(request.params.key, request.query);
      // Fall through to the app's own not-found handler, so the response is the
      // ordinary envelope and an enumerator learns nothing from the shape.
      if (!resolved) return reply.callNotFound();
      return reply.redirect(resolved.target, resolved.statusCode);
    },
  );
}
