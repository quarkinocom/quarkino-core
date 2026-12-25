import type { FastifyInstance } from "fastify";
import { postGuestLink } from "../../controllers/helpdesk/admin-guest-link.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import { ticketParamsSchema } from "../../models/helpdesk/admin-conversations.schemas.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const guestLinkResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["guestLink"],
  properties: {
    guestLink: {
      type: "object",
      additionalProperties: false,
      required: ["expiresAt"],
      properties: {
        expiresAt: {
          type: "string",
          format: "date-time",
          description:
            "When the new link stops opening the ticket. The link itself is in the email only.",
        },
      },
    },
  },
} as const;

/**
 * A guest's new link to their ticket, sent by an operator (#182 C11, D-011
 * §9.1), over C6's links. Beside the ticket writes, under `/tickets`.
 */
export default function adminHelpdeskGuestLinkRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.post<{ Params: { conversationId: string } }>(
    "/tickets/:conversationId/guest-link",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.process",
        "POST /admin/helpdesk/tickets/:conversationId/guest-link",
      ),
      schema: {
        tags: [tag],
        summary: "Email a guest a new link to their ticket",
        operationId: "reissueHelpdeskGuestLink",
        description:
          "Mints a new link to the guest's ticket and emails it to the address the conversation " +
          "holds, in the acknowledgement's copy (`helpdesk.ticket_received`). Once the email is " +
          "accepted, every older link of the ticket stops working; if it is not (the requester's " +
          "tickets switched off, no email channel, a refused send) the new link is dropped, the " +
          "old ones keep working, and the answer is 503 `helpdesk.guest_link_not_sent`. A ticket " +
          "an account requested, or one with no address, is 422 `helpdesk.not_a_guest_ticket`. " +
          "A conversation outside the caller's scope is 404 `helpdesk.conversation_not_found`, " +
          "as a missing one; another organisation's (`helpdesk:oversee@all_orgs`) is 403 " +
          "`helpdesk.cross_organization_write`. Audited, without the token. At most 10 per " +
          "operator in 10 minutes: each one emails somebody outside the organisation.",
        "x-stability": STABILITY,
        security: sec,
        params: ticketParamsSchema,
        response: {
          201: guestLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
    },
    postGuestLink,
  );
}
