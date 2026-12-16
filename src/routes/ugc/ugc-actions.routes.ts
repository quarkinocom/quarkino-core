import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  reactBodySchema,
  reactionResultSchema,
  reportBodySchema,
  ugcIdParamsSchema,
  ugcReportResultSchema,
} from "../../models/ugc/ugc.schemas.js";
import { postReact, postReport } from "../../controllers/ugc/ugc.controller.js";

/**
 * Signed-in engagement on any visible UGC post (M24 T24.4), mounted under `/ugc`.
 * A guest can't react/report (401). Reacting is per-user (flip/clear); reporting
 * is one-per-reporter and can't target your own post.
 */
export default function ugcActionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.post<{ Params: { id: string }; Body: { value: 1 | -1 | 0 } }>(
    "/:id/react",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        tags: ["ugc"],
        summary: "Like / dislike / clear my reaction on a post",
        operationId: "reactToUgcPost",
        security: [{ cookieAuth: [] }],
        params: ugcIdParamsSchema,
        body: reactBodySchema,
        response: { 200: reactionResultSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    postReact,
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/:id/report",
    {
      config: { rateLimit: { max: 20, timeWindow: "10 minutes" } },
      schema: {
        tags: ["ugc"],
        summary: "Report another user's post (one per reporter)",
        operationId: "reportUgcPost",
        security: [{ cookieAuth: [] }],
        params: ugcIdParamsSchema,
        body: reportBodySchema,
        response: {
          201: ugcReportResultSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postReport,
  );
}
