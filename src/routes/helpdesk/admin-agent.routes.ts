import type { FastifyInstance } from "fastify";
import {
  getMe,
  postMeHeartbeat,
  putMeStatus,
} from "../../controllers/helpdesk/admin-agent.controller.js";
import {
  agentResponseSchema,
  agentStatusBodySchema,
  type AgentStatus,
} from "../../models/helpdesk/admin-agent.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const ACTING_NOTE =
  " In the organisation `X-Organization` names: an operator has a status and a presence per " +
  "organisation. Asks `helpdesk_conversations.process`, which `helpdesk:work` grants.";

/**
 * The operator's own place on the helpdesk (#182 C8, D-011 §5.5, §9.1):
 * `/admin/helpdesk/me`, the heartbeat that keeps them present and the status
 * they declare. Mounted only where the opt-in `helpdesk` module runs.
 */
export default function adminHelpdeskAgentRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get(
    "/me",
    {
      // A read, so the read verb: an overseer reads their own state too, and
      // is never `available` (routing asks for `helpdesk:work`).
      onRequest: fastify.requirePermission("helpdesk_conversations.view", "GET /admin/helpdesk/me"),
      schema: {
        tags: [tag],
        summary: "The caller's helpdesk status, presence and teams",
        operationId: "getHelpdeskMe",
        description:
          "What the caller declared (ONLINE, AWAY or OFFLINE; OFFLINE until the first " +
          "declaration), whether a heartbeat keeps them present, whether routing may hand them " +
          "a conversation (`available`), the heartbeat's cadence, and the active teams they are " +
          "on. The first call of a desk session: then start the heartbeat. Writes nothing. An " +
          "overseer without `helpdesk:work` reads it too, and is never available." +
          ACTING_NOTE,
        "x-stability": STABILITY,
        security: sec,
        response: { 200: agentResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getMe,
  );

  fastify.post(
    "/me/heartbeat",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.process",
        "POST /admin/helpdesk/me/heartbeat",
      ),
      schema: {
        tags: [tag],
        summary: "Keep the caller present for routing",
        operationId: "postHelpdeskMeHeartbeat",
        description:
          "Keeps the caller present for `heartbeat.ttlSeconds` (75 s); post it every " +
          "`heartbeat.intervalSeconds` (30 s) while the desk is open, from any client. Held in " +
          "Redis only, never in the database; nothing is written when it lapses. At most one per " +
          "10 s per caller and organisation (429 `helpdesk.heartbeat_too_frequent`, with `Retry-After`). " +
          "The first heartbeat of a stretch, while ONLINE, asks routing to pass over the caller's " +
          "teams." +
          ACTING_NOTE,
        "x-stability": STABILITY,
        security: sec,
        response: {
          204: { type: "null", description: "Present." },
          401: errorRef,
          403: errorRef,
          429: errorRef,
        },
      },
    },
    postMeHeartbeat,
  );

  fastify.put<{ Body: { status: AgentStatus } }>(
    "/me/status",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.process",
        "PUT /admin/helpdesk/me/status",
      ),
      schema: {
        tags: [tag],
        summary: "Declare the caller ONLINE, AWAY or OFFLINE",
        operationId: "putHelpdeskMeStatus",
        description:
          "Routing hands conversations only to an operator who is ONLINE and present; AWAY and " +
          "OFFLINE take none, and keep what they own. The same status again changes nothing, " +
          "and keeps when it began. Going ONLINE while present asks routing to pass over the " +
          "caller's teams. Answers as `GET /admin/helpdesk/me`." +
          ACTING_NOTE,
        "x-stability": STABILITY,
        security: sec,
        body: agentStatusBodySchema,
        response: { 200: agentResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    putMeStatus,
  );
}
