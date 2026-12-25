import type { FastifyInstance } from "fastify";
import { getRealtimeOverview } from "../../controllers/admin/realtime.controller.js";
import { realtimeOverviewResponseSchema } from "../../models/admin/realtime.schemas.js";
import { instanceRead } from "../../plugins/instance-guard.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * What an operator sees of the live connections (M81 T81.4).
 *
 * Behind `realtime:view`, which the developer and the super-admin hold and no
 * operational role does: the answer names hosts and process ids, and says how
 * busy the instance is. It is not behind the feature `realtime`: with the
 * layer off the answer is `enabled: false` and what could not be said, which
 * is exactly when somebody looks.
 */
export default function adminRealtimeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get(
    "/",
    {
      onRequest: instanceRead(fastify, "realtime.view", "GET /admin/realtime"),
      schema: {
        tags: ["admin-realtime"],
        summary: "What the real-time layer holds and did, per process",
        operationId: "getRealtimeOverview",
        description:
          "Per process: live connections by transport, subscriptions by kind, what waits for " +
          "slow readers and the most that ever did, and the last hour's events published, " +
          "dropped (by why) and connections refused; then the totals, and the `realtime` " +
          "settings a new connection is held to. A process is listed once it has held a " +
          "connection or published an event, and for thirty seconds after its last report. " +
          "Counts only: no topic, no person, no address.",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        response: {
          200: realtimeOverviewResponseSchema,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getRealtimeOverview,
  );
}
