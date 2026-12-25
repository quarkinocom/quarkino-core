import type { FastifyInstance } from "fastify";
import {
  deleteWidget,
  getWidgetById,
  getWidgets,
  patchWidget,
  postWidget,
  postWidgetSecretRotation,
} from "../../controllers/helpdesk/admin-widgets.controller.js";
import {
  createWidgetBodySchema,
  rotatedWidgetSecretResponseSchema,
  updateWidgetBodySchema,
  widgetListQuerySchema,
  widgetListResponseSchema,
  widgetParamsSchema,
  widgetResponseSchema,
} from "../../models/helpdesk/admin-widget.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import type { WidgetInput } from "../../services/helpdesk/chat/widget-admin.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const SCOPE_NOTE =
  " Only the widgets of the organisation `X-Organization` names: another organisation's is the " +
  "same 404 `helpdesk.widget_not_found` as one that does not exist, for an overseer of every " +
  "organisation too.";

/**
 * An organisation's chat widgets (#183 D2, livechat-technical §3.2): what a
 * site embeds, which sites may, and the signing secret of the `jwt` identity
 * mode. Guarded by `helpdesk:configure` (`helpdesk_settings.*`). No feature:
 * the module being composed is the switch, as for the rest of the desk; the
 * public widget routes are `helpdesk_chat`'s (D3).
 */
export default function adminHelpdeskWidgetRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const freshStepUp = buildFreshStepUpGuard(fastify);

  fastify.get<{ Querystring: ListQueryInput & { state?: "active" | "inactive" | "revoked" } }>(
    "/widgets",
    {
      onRequest: fastify.requirePermission("helpdesk_settings.list", "GET /admin/helpdesk/widgets"),
      schema: {
        tags: [tag],
        summary: "The organisation's chat widgets",
        operationId: "listHelpdeskWidgets",
        description:
          "Newest first by default, revoked ones included (as history) unless `state` narrows " +
          "the list. A widget's signing secret is never in it: `hasJwtSecret` says whether one " +
          "was made." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        querystring: widgetListQuerySchema,
        response: { 200: widgetListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getWidgets,
  );

  fastify.post<{ Body: WidgetInput & { name: string } }>(
    "/widgets",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.create",
        "POST /admin/helpdesk/widgets",
      ),
      schema: {
        tags: [tag],
        summary: "Create a chat widget",
        operationId: "createHelpdeskWidget",
        description:
          "Answers the widget with its public `key`, minted by the server: what the embedding " +
          "page names it by. It grants nothing. `allowedOrigins` holds the sites that may embed " +
          "it, each exactly `https://` + host + optional port; empty, no page may yet. The " +
          "teams offered must be the organisation's active ones. What the schema cannot check is " +
          "422 `helpdesk.widget_config_invalid` with `details.fields`. No signing secret is made " +
          "here: `POST /admin/helpdesk/widgets/{id}/rotate-secret` makes one. Audited." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        body: createWidgetBodySchema,
        response: {
          201: widgetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    postWidget,
  );

  fastify.get<{ Params: { id: string } }>(
    "/widgets/:id",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.view",
        "GET /admin/helpdesk/widgets/:id",
      ),
      schema: {
        tags: [tag],
        summary: "One chat widget",
        operationId: "getHelpdeskWidget",
        description:
          "The widget as the editor reads it, a revoked one included. Never its signing secret." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: widgetParamsSchema,
        response: {
          200: widgetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getWidgetById,
  );

  fastify.patch<{ Params: { id: string }; Body: WidgetInput }>(
    "/widgets/:id",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.edit",
        "PATCH /admin/helpdesk/widgets/:id",
      ),
      schema: {
        tags: [tag],
        summary: "Change a chat widget, or switch it off and on",
        operationId: "updateHelpdeskWidget",
        description:
          "Each field given replaces what was there; `config` and `allowedOrigins` are replaced " +
          "whole, never merged. `isActive: false` switches the widget off: a page that names it " +
          "is answered as for an unknown widget, and its visitors' connections end at the next " +
          "recheck; `true` switches it back. A revoked widget is 409 `helpdesk.widget_revoked`. " +
          "422 `helpdesk.widget_config_invalid` as for the create. Audited with what changed." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: widgetParamsSchema,
        body: updateWidgetBodySchema,
        response: {
          200: widgetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchWidget,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/widgets/:id",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.destroy",
        "DELETE /admin/helpdesk/widgets/:id",
      ),
      schema: {
        tags: [tag],
        summary: "Revoke a chat widget, for good",
        operationId: "revokeHelpdeskWidget",
        description:
          "Switches the widget off and stamps it revoked: its key is refused from the next request " +
          "as an unknown one is and never issued again, its visitors' connections end at the next " +
          "recheck, and it can no longer be changed. The row stays, with its visitors and their " +
          "conversations. Asked again, it answers the widget as it stands. Audited once." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: widgetParamsSchema,
        response: {
          200: widgetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteWidget,
  );

  fastify.post<{ Params: { id: string } }>(
    "/widgets/:id/rotate-secret",
    {
      onRequest: [
        fastify.requirePermission(
          "helpdesk_settings.config",
          "POST /admin/helpdesk/widgets/:id/rotate-secret",
        ),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Make a widget's signing secret (the new one answered once)",
        operationId: "rotateHelpdeskWidgetSecret",
        description:
          "Answers a new HS256 signing secret for the `jwt` identity mode, and **this response " +
          "is the only place it appears**: it is sealed by the secret box and never answered " +
          "again. The previous one stops verifying at once: there is no overlap, so the host " +
          "application moves to the new secret before it signs another token. A revoked widget " +
          "is 409 `helpdesk.widget_revoked`. Sent with `Cache-Control: no-store`. Requires a " +
          "FRESH step-up. Audited, without the secret." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: widgetParamsSchema,
        response: {
          200: rotatedWidgetSecretResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postWidgetSecretRotation,
  );
}
