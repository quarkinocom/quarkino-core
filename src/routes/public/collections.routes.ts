import type { FastifyInstance } from "fastify";
import { getPublicCollection } from "../../controllers/content/collection.controller.js";
import {
  collectionKeyParamsSchema,
  publicCollectionQuerySchema,
  publicCollectionResponseSchema,
} from "../../models/content/collection.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { appendVary } from "../../utils/vary.js";

/**
 * Public reads of curated collections (M52 T52.6) — the tokenless call a
 * storefront makes to render a rail by its handle.
 *
 * Only members the caller may see are returned, the total is over that same
 * set, and the order is a contiguous ordinal rather than the stored position.
 * `collection-read.service.ts` documents what the projection omits and why.
 *
 * An empty collection is an empty ordered set, not a 404 (#553 AC 10); a
 * collection whose members are all invisible is indistinguishable from it. Only
 * an unknown key is a 404.
 */
export default function publicCollectionRoutes(fastify: FastifyInstance) {
  // Optional, never refusing. A tokenless request reads as a guest; a signed-in
  // one is recognised because a member may be entitled to entries a guest is
  // not, and the gate needs to know which.
  fastify.addHook("onRequest", fastify.authenticateOptional);

  fastify.addHook("onSend", (request, reply, payload, done) => {
    if (typeof reply.getHeader("Cache-Control") !== "string") {
      // A recognised caller's page VARIES by what they are entitled to, so it
      // must never land in a shared cache — serving one member's rail to the
      // next visitor is the failure this line exists to prevent, and it is the
      // same rule `content.routes.ts` applies for the same reason.
      reply.header(
        "Cache-Control",
        request.authUserId ? "private, max-age=0, no-store" : "public, max-age=60",
      );
    }
    // The matching half, on this router for the same reason (#928). It was
    // filed against the content router and the collections scenario recorded
    // "on this router too" — same directive, same two bodies, same missing key.
    //
    // On BOTH branches: `Vary` decides matching through the STORED response,
    // and the stored one is the guest copy. See `content.routes.ts`.
    appendVary(reply, "Cookie", "Authorization");
    done(null, payload);
  });

  fastify.get<{
    Params: { key: string };
    Querystring: { page?: number; pageSize?: number; locale?: string };
  }>(
    "/:key",
    {
      schema: {
        tags: ["collections"],
        summary: "Get a curated collection's visible members, in editorial order",
        operationId: "getCuratedCollection",
        params: collectionKeyParamsSchema,
        querystring: publicCollectionQuerySchema,
        response: { 200: publicCollectionResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    getPublicCollection,
  );
}
