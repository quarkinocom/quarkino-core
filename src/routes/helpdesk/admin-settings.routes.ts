import type { FastifyInstance } from "fastify";
import {
  getDepartmentSettingsById,
  putDepartmentSettingsById,
} from "../../controllers/helpdesk/admin-settings.controller.js";
import {
  departmentSettingsBodySchema,
  departmentSettingsParamsSchema,
  departmentSettingsResponseSchema,
} from "../../models/helpdesk/admin-agent.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ChatSettingsInput } from "../../services/helpdesk/chat/routing/chat-settings.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const SCOPE_NOTE =
  " A department of the organisation `X-Organization` names; another organisation's is the " +
  "same 404 `department.not_found` as one that does not exist.";

/**
 * A department's helpdesk settings (#182 C8, `ticketing-technical.md` §5.3):
 * how the team's queue is routed. Guarded by `helpdesk:configure`
 * (`helpdesk_settings.*`). The department itself is the kernel's
 * (`/admin/departments`, `departments:manage`).
 */
export default function adminHelpdeskSettingsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { id: string } }>(
    "/departments/:id/settings",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.view",
        "GET /admin/helpdesk/departments/:id/settings",
      ),
      schema: {
        tags: [tag],
        summary: "How a department's helpdesk queue is routed",
        operationId: "getHelpdeskDepartmentSettings",
        description:
          "The team's routing strategy (`manual` until it is set, with `updatedAt: null`), its " +
          "live chat settings (office hours, queue limit and chats per operator; null until set), " +
          "and the strategies this instance composes. Reading writes nothing." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentSettingsParamsSchema,
        response: {
          200: departmentSettingsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getDepartmentSettingsById,
  );

  fastify.put<{ Params: { id: string }; Body: { routingStrategy: string } & ChatSettingsInput }>(
    "/departments/:id/settings",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.edit",
        "PUT /admin/helpdesk/departments/:id/settings",
      ),
      schema: {
        tags: [tag],
        summary: "Set how a department's helpdesk queue is routed",
        operationId: "putHelpdeskDepartmentSettings",
        description:
          "`manual`: conversations wait in the team's queue for a claim. `round_robin`: to the " +
          "available operator handed one longest ago. `least_loaded`: to the available operator " +
          "owning the fewest open conversations. Available: on the team, ONLINE, present (a live " +
          "heartbeat) and holding `helpdesk:work`. A strategy this instance does not compose is " +
          "422 `helpdesk.routing_strategy_unknown`. A change is audited; a change to an automatic " +
          "strategy routes what is waiting at once. A deactivated team keeps its settings and " +
          "routes nothing. A live chat counts against its operator's chat limit, not their open " +
          "conversations: it goes to an available operator serving fewer chats than " +
          "`maxConcurrentChats` (their own profile's, else the team's, else 3). The team's live " +
          "chat settings (`officeHours`, `maxQueueLength`, `maxConcurrentChats`) are kept when " +
          "absent and cleared by null; office hours the calendar cannot read are 422 " +
          "`helpdesk.office_hours_invalid` on `officeHours`." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentSettingsParamsSchema,
        body: departmentSettingsBodySchema,
        response: {
          200: departmentSettingsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putDepartmentSettingsById,
  );
}
