import type { FastifyReply, FastifyRequest } from "fastify";
import { realtimeOverview } from "../../services/realtime/overview.js";

/** GET /admin/realtime: what the layer holds and did, per process (M81 T81.4). */
export async function getRealtimeOverview(_request: FastifyRequest, reply: FastifyReply) {
  // Figures of this moment: never a cache's to serve a minute later.
  reply.header("cache-control", "no-store");
  return realtimeOverview();
}
