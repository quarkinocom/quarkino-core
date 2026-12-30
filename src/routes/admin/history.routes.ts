import type { FastifyInstance } from "fastify";
import {
  getChangeHistory,
  postHistorySearch,
  postRestoreChange,
  type HistorySearchBody,
} from "../../controllers/admin/admin-history.controller.js";
import {
  historyListResponseSchema,
  historyParamsSchema,
  historySearchBodySchema,
  historySearchResponseSchema,
  listHistoryQuerySchema,
  restoreChangeBodySchema,
} from "../../models/history/history.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * A record's field-level change history (M37 T37.1c).
 *
 * ONE route addressed by target type, rather than six near-identical
 * `/<resource>/:id/history` routes. The capability is still resolved per target
 * type — from the tracked-model registry, inside the service — which is what
 * the requirement actually is: reading an order's history must not be implied
 * by reading a content entry's. Six copies of one handler would have made that
 * rule six things to keep in step instead of one.
 */
export default function adminHistoryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { targetType: string; targetId: string }; Querystring: ListQueryInput }>(
    "/:targetType/:targetId",
    {
      schema: {
        tags: ["admin-history"],
        summary: "Read a record's field-level change history",
        operationId: "getRecordHistory",
        description:
          "Requires the capability that guards the TARGET's own resource. Fields whose " +
          "sensitivity withholds their values are returned with `valuesRecorded: false` and no " +
          "before/after, which is a different answer from a field that changed to null.",
        security: [{ cookieAuth: [] }],
        params: historyParamsSchema,
        querystring: listHistoryQuerySchema,
        response: {
          200: historyListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getChangeHistory,
  );

  /**
   * The reverse lookup (M56 T56.6, #226).
   *
   * Declared before the two `:targetType` routes and addressed by a body rather
   * than a path, so `search` can never be read as a target type — and, more to
   * the point, so the value being searched for stays out of the access log.
   *
   * 🔒 The route gate is `history:search` and it is NOT the whole gate: the
   * service also requires the capability guarding the target type, and both are
   * asserted in each direction. One capability here would have made this
   * endpoint a way around every gate the forward read preserves.
   */
  fastify.post<{ Body: HistorySearchBody }>(
    "/search",
    {
      onRequest: fastify.requireCapability("history:search"),
      schema: {
        tags: ["admin-history"],
        summary: "Find the changes that set a field to a value",
        operationId: "searchChangeHistory",
        description:
          "Requires `history:search` AND the capability guarding the target type — searching an " +
          "order's history is not implied by being allowed to search at all. Only fields whose " +
          "values were recorded can be searched; a field recorded without its values, an " +
          "excluded field and an unknown field are refused identically, so the endpoint does not " +
          "report which columns exist. Matches are narrowed to targets the caller could already " +
          "read, and the total counts only those — a search whose matches are all invisible is " +
          "indistinguishable from one that matched nothing. At most 2000 distinct targets are " +
          "considered, newest first. Every search is itself audited, by field and never by value.",
        security: [{ cookieAuth: [] }],
        body: historySearchBodySchema,
        response: {
          200: historySearchResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postHistorySearch,
  );

  fastify.post<{
    Params: { targetType: string; targetId: string };
    Body: { changeRecordId: string; fields?: string[] };
  }>(
    "/:targetType/:targetId/restore",
    {
      schema: {
        tags: ["admin-history"],
        summary: "Restore a recorded value",
        operationId: "restoreHistoryValue",
        description:
          "Only for models declared restorable — one at launch, and every refusal says why. " +
          "The restore is recorded as a NEW change with operation RESTORE; the change it undoes " +
          "is never removed, because a history that can be rewound is not evidence. " +
          "Only from the root organisation: a value that could be restored is 403 " +
          "`history.restore_belongs_to_the_instance` from inside another.",
        security: [{ cookieAuth: [] }],
        params: historyParamsSchema,
        body: restoreChangeBodySchema,
        response: {
          200: {
            type: "object",
            required: ["restored"],
            properties: { restored: { type: "boolean" } },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postRestoreChange,
  );
}
