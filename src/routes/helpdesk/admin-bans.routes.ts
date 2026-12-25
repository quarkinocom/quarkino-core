import type { FastifyInstance } from "fastify";
import { deleteBan, getBans, postBan } from "../../controllers/helpdesk/admin-bans.controller.js";
import {
  banListQuerySchema,
  banListResponseSchema,
  banParamsSchema,
  banResponseSchema,
  createBanBodySchema,
} from "../../models/helpdesk/admin-ban.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { BanInput, BanListQuery } from "../../services/helpdesk/chat/ban-admin.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const SCOPE_NOTE =
  " Only the bans of the organisation `X-Organization` names: another organisation's is the " +
  "same 404 as one that does not exist, for an overseer of every organisation too.";

const NO_ORACLE =
  " A banned visitor is never told: its widget calls are answered the 401 an unknown visitor " +
  "token gets, and a visitor start from a banned address the 429 a busy address gets.";

/**
 * An organisation's visitor bans (#183 D9, livechat-product §12): who may no
 * longer reach its chat widgets. Guarded by `helpdesk:moderate`: the list by
 * `helpdesk_moderation.list`, a ban and its lifting by `.block`. No feature: the module being composed is the
 * switch, as for the widgets themselves.
 */
export default function adminHelpdeskBanRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: BanListQuery }>(
    "/bans",
    {
      onRequest: fastify.requirePermission("helpdesk_moderation.list", "GET /admin/helpdesk/bans"),
      schema: {
        tags: [tag],
        summary: "The organisation's visitor bans",
        operationId: "listHelpdeskBans",
        description:
          "Newest first by default, expired ones included until retention takes them (30 days " +
          "after their expiry) unless `state` narrows the list; `visitorId` gives one visitor's. " +
          "Each names its visitor and what it covers; never an address or a digest of one." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        querystring: banListQuerySchema,
        response: { 200: banListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getBans,
  );

  fastify.post<{ Body: BanInput }>(
    "/bans",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_moderation.block",
        "POST /admin/helpdesk/bans",
      ),
      schema: {
        tags: [tag],
        summary: "Ban a widget visitor, and perhaps its address",
        operationId: "createHelpdeskBan",
        description:
          "Bans one of the organisation's visitors from its chat widgets, from the next request: " +
          'with `covers: "address"` also the one address it last came from, with `"bucket"` ' +
          "every address of that address's IPv6 /64 (an IPv4 address is its own bucket). Its " +
          "open realtime connection ends at the next recheck. `expiresAt` ends it by itself; " +
          "absent, it stands until lifted. Another organisation's visitor, or a missing one, is " +
          "404 `helpdesk.visitor_not_found`. 422 `helpdesk.ban_invalid` names in `details.fields` " +
          "an expiry not in the future, or an address the visitor has no digest of. Audited, " +
          "without the address." +
          NO_ORACLE +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        body: createBanBodySchema,
        response: {
          201: banResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postBan,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/bans/:id",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_moderation.block",
        "DELETE /admin/helpdesk/bans/:id",
      ),
      schema: {
        tags: [tag],
        summary: "Lift a visitor's ban",
        operationId: "liftHelpdeskBan",
        description:
          "The ban refuses nothing from the next request; the visitor and the address it covered " +
          "are answered as any other. It is deleted: the audit log keeps who banned, what, until " +
          "when, and who lifted it. One already lifted is 404 `helpdesk.ban_not_found`. Audited." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: banParamsSchema,
        response: {
          204: { type: "null", description: "Lifted." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteBan,
  );
}
