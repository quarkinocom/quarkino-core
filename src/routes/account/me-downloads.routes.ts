import type { FastifyInstance } from "fastify";
import {
  issueOwnDownloadLink,
  listOwnDownloads,
} from "../../services/order/download-library.service.js";
import {
  downloadIdParamsSchema,
  downloadLinkResponseSchema,
  downloadListQuerySchema,
  downloadListResponseSchema,
} from "../../models/order/download-library.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The buyer's own library (M62b T62.8, #1).
 *
 * 🔒 Two endpoints with very different risk, and they are separated for that
 * reason. The list is an ordinary authenticated read of rows the caller owns.
 * The link is a **capability mint**: it produces an unforgeable token that
 * opens a file, so it is declared `metered` in `rate-limit-tiers.ts` — keyed by
 * actor, 30/hour — which is the tier for endpoints that mint or spend, not the
 * write tier its method would otherwise put it in.
 *
 * Neither endpoint takes a customer id. The owner comes from the session, and
 * the ownership predicate is inside the query, so another buyer's entitlement
 * id and an invented one are the same 404 (AC2).
 */
export default function meDownloadRoutes(fastify: FastifyInstance) {
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/downloads",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The files this account has bought",
        operationId: "listMyDownloads",
        description:
          "One row per purchased file per order — the same file bought twice appears twice, each " +
          "naming its own order, because each purchase carries its own allowance and expiry. A " +
          "refunded or cancelled order's files are not listed. An expired row is listed with " +
          "`expired: true` rather than hidden: a new link can be minted for it.",
        security: sec,
        querystring: downloadListQuerySchema,
        response: { 200: downloadListResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    async (request, reply) =>
      reply.code(200).send(await listOwnDownloads(request.user.userId, request.query)),
  );

  fastify.post<{ Params: { id: string } }>(
    "/downloads/:id/link",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Mint a fresh download link for a file this account owns",
        operationId: "createMyDownloadLink",
        description:
          "Returns a single-use-counted, expiring, unforgeable link — M18's own grant machinery, " +
          "re-tokenised. The PREVIOUS link stops working immediately, so a leaked or expired one " +
          "is cut off by asking for another. The purchase's download allowance is not reset: " +
          "when it is spent the answer is 409, not another link.",
        security: sec,
        params: downloadIdParamsSchema,
        response: {
          200: downloadLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    async (request, reply) =>
      reply.code(200).send(
        await issueOwnDownloadLink(request.user.userId, request.params.id, {
          ip: request.ip,
          baseUrl: request.server.config.PUBLIC_APP_URL,
        }),
      ),
  );
}
