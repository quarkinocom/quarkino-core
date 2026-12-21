import type { FastifyInstance } from "fastify";
import {
  getTimeline,
  postConfirmTimelineNode,
  postRecordTimelineNode,
} from "../../controllers/admin/admin-timeline.controller.js";
import {
  recordTimelineNodeBodySchema,
  timelineConfirmResponseSchema,
  timelineNodeSchema,
  timelineNodeParamsSchema,
  timelineParamsSchema,
  timelineQuerySchema,
  timelineResponseSchema,
} from "../../models/timeline/timeline.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * A record's timeline (M37 T37.2), and attesting to one of its nodes.
 *
 * The same addressing as the change history, for the same reason: the
 * capability is the TARGET's own, resolved from the timeline registry inside
 * the service. Confirming is gated separately, on the target's confirm
 * PERMISSION — being able to look at something is not the same right as
 * vouching for it.
 */
export default function adminTimelineRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{
    Params: { targetType: string; targetId: string };
    Querystring: { page?: number; pageSize?: number };
  }>(
    "/:targetType/:targetId",
    {
      schema: {
        tags: ["admin-timeline"],
        summary: "Read a record's timeline",
        operationId: "getTimeline",
        description:
          "Declared nodes merged with the rows an existing table was already recording — " +
          "`order_events`, `case_events` — which are read through an adapter and never migrated.",
        security: [{ cookieAuth: [] }],
        params: timelineParamsSchema,
        querystring: timelineQuerySchema,
        response: {
          200: timelineResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getTimeline,
  );

  fastify.post<{
    Params: { targetType: string; targetId: string };
    Body: { kind: string; type: string; note?: string };
  }>(
    "/:targetType/:targetId/nodes",
    {
      schema: {
        tags: ["admin-timeline"],
        summary: "Record a step on a record's timeline",
        operationId: "recordTimelineNode",
        "x-stability": "experimental",
        description:
          "One of the kinds the target declares, for whoever may confirm on it. An undeclared kind " +
          "is refused 409; a record outside the acting organisation is 404. The optional note is " +
          "for colleagues and never reaches the customer's tracker. Audited.",
        security: [{ cookieAuth: [] }],
        params: timelineParamsSchema,
        body: recordTimelineNodeBodySchema,
        response: {
          201: timelineNodeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postRecordTimelineNode,
  );

  fastify.post<{ Params: { nodeId: string } }>(
    "/nodes/:nodeId/confirm",
    {
      schema: {
        tags: ["admin-timeline"],
        summary: "Confirm a timeline node",
        operationId: "confirmTimelineNode",
        description:
          "Records who attested and when. A node whose kind is not declared confirmable is " +
          "refused 409, and a second confirmation is refused rather than silently replacing the " +
          "first — who is answerable is the fact being recorded.",
        security: [{ cookieAuth: [] }],
        params: timelineNodeParamsSchema,
        response: {
          200: timelineConfirmResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postConfirmTimelineNode,
  );
}
