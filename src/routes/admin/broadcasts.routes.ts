import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  deleteBroadcastById,
  getBroadcastById,
  getBroadcastDeliveries,
  getBroadcastMessage,
  getBroadcasts,
  patchBroadcast,
  postBroadcast,
  postBroadcastCancel,
  postBroadcastPreview,
  postBroadcastSend,
} from "../../controllers/admin/broadcast.controller.js";
import {
  broadcastCancelResponseSchema,
  broadcastDeliveriesQuerySchema,
  broadcastDetailResponseSchema,
  broadcastMessageQuerySchema,
  broadcastMessageResponseSchema,
  broadcastDeliveriesResponseSchema,
  broadcastIdParamsSchema,
  broadcastListQuerySchema,
  broadcastListResponseSchema,
  broadcastPreviewResponseSchema,
  broadcastResponseSchema,
  broadcastSendResponseSchema,
  createBroadcastBodySchema,
  previewBroadcastBodySchema,
  updateBroadcastBodySchema,
} from "../../models/admin/broadcast.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import type {
  BroadcastDeliveriesQuery,
  BroadcastInput,
  BroadcastPatch,
} from "../../services/notifications/broadcasts/broadcast.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

const tag = "admin-broadcasts";
const sec = [{ cookieAuth: [] }];

const STABILITY = "experimental";

/**
 * One message to an audience, at the desk (M81 T81.17).
 *
 * Behind `broadcasts:manage`, which the developer and the super-admin hold
 * and no operational role does. Sending also asks for a fresh step-up,
 * whatever the instance's 2FA policy says: it writes to every account an
 * audience holds, through a channel that may bill for each, and an unattended
 * browser must not be able to do that. Drafting, previewing (one message, to
 * the operator's own address) and stopping do not: stopping is the act that
 * must not wait for a second factor.
 */
export default function adminBroadcastRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const freshStepUp = buildFreshStepUpGuard(fastify);

  fastify.get<{ Querystring: ListQueryInput & { status?: string } }>(
    "/",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.list", "GET /admin/broadcasts"),
        instanceOnly("broadcasts.list", "broadcast.instance_only"),
      ],
      config: {
        listCounts: {
          drafts: { status: "DRAFT" },
          queued: { status: "QUEUED" },
          sending: { status: "SENDING" },
          sent: { status: "SENT" },
          failed: { status: "FAILED" },
        },
      },
      schema: {
        tags: [tag],
        summary: "List broadcasts (paginated)",
        operationId: "listBroadcasts",
        description:
          "Every broadcast, newest first, each with its counts read from its deliveries. " +
          "`availableAudiences` is every audience a broadcast can be sent to here: the ones " +
          "this instance's modules declare.",
        "x-stability": STABILITY,
        security: sec,
        querystring: broadcastListQuerySchema,
        response: {
          200: broadcastListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getBroadcasts,
  );

  fastify.post<{ Body: BroadcastInput }>(
    "/",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.create", "POST /admin/broadcasts"),
        instanceOnly("broadcasts.create", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Create a draft broadcast",
        operationId: "createBroadcast",
        description:
          "A draft reaches nobody. Its audience is a key from `availableAudiences` (422 " +
          "`broadcast.audience_unknown`, or `broadcast.audience_params_invalid` for " +
          "parameters the audience refuses), its channel is active and of a composed " +
          "provider (422 `broadcast.channel_unusable`), and its content is written for that " +
          "channel's kind and includes the default locale. `class` has no default.",
        "x-stability": STABILITY,
        security: sec,
        body: createBroadcastBodySchema,
        response: {
          201: broadcastResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    postBroadcast,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.view", "GET /admin/broadcasts/:id"),
        instanceOnly("broadcasts.view", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Read a broadcast and its counts",
        operationId: "getBroadcast",
        description:
          "The broadcast and its counts (total, sent, failed, skipped, pending), read from " +
          "its deliveries when asked: while it is being sent they move, and `total` is the " +
          "audience's size only once the status is no longer `SENDING`.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        response: {
          200: broadcastDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getBroadcastById,
  );

  fastify.get<{ Params: { id: string }; Querystring: { locale?: string } }>(
    "/:id/message",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.view", "GET /admin/broadcasts/:id/message"),
        instanceOnly("broadcasts.view", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Read a broadcast's message as a recipient would get it",
        operationId: "getBroadcastMessage",
        description:
          "Rendered through the copy of the broadcast's class for its channel's kind, as the " +
          "send renders it, and sent to nobody: no address of the operator's is needed and " +
          "nothing is billed or recorded. The way out in a marketing message is the operator's " +
          "own. Of a broadcast that was sent, it is what was written through the copy as it " +
          "stands now. `refusal` says why nobody would be sent it. 422 " +
          "`broadcast.channel_unusable` where the channel is gone or off.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        querystring: broadcastMessageQuerySchema,
        response: {
          200: broadcastMessageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    getBroadcastMessage,
  );

  fastify.patch<{ Params: { id: string }; Body: BroadcastPatch }>(
    "/:id",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.edit", "PATCH /admin/broadcasts/:id"),
        instanceOnly("broadcasts.edit", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Change a draft broadcast",
        operationId: "updateBroadcast",
        description:
          "Only a draft is changed (409 `broadcast.not_a_draft`). What is given replaces " +
          "what was there, and the whole is checked again: content written for one kind of " +
          "channel is answered about when the channel becomes another.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        body: updateBroadcastBodySchema,
        response: {
          200: broadcastResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchBroadcast,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.edit", "DELETE /admin/broadcasts/:id"),
        instanceOnly("broadcasts.edit", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Delete a draft",
        operationId: "deleteBroadcast",
        description:
          "Only a `DRAFT`: 409 `broadcast.not_a_draft` for one that was sent, whatever became " +
          "of it, because it is the record of who was written to. Of a delete and a send at " +
          "once, one wins. Cannot be taken back. Audited.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteBroadcastById,
  );

  fastify.post<{ Params: { id: string }; Body: { locale?: string } | undefined }>(
    "/:id/preview",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.edit", "POST /admin/broadcasts/:id/preview"),
        instanceOnly("broadcasts.edit", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Send a draft to yourself, and read what sending it would cost",
        operationId: "previewBroadcast",
        description:
          "Exactly one real message, through the broadcast's channel, to the acting " +
          "operator's own address or account on it: there is no destination parameter. It is " +
          "a test send: billed where the channel bills, left out of the delivery analytics, " +
          "and not one of the broadcast's deliveries. `estimate` is the audience's count and, " +
          "for a metered kind whose channel states a price, that count times the price.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        body: previewBroadcastBodySchema,
        response: {
          200: broadcastPreviewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postBroadcastPreview,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/send",
    {
      onRequest: [
        // Named here as well as on the plugin: an `Idempotency-Key` is kept
        // per person, and the route says who that is where it opts in.
        fastify.authenticateAdmin,
        fastify.requirePermission("broadcasts.process", "POST /admin/broadcasts/:id/send"),
        instanceOnly("broadcasts.process", "broadcast.instance_only"),
        freshStepUp,
      ],
      // Sending twice is the failure this route exists to prevent. The key is
      // required: a repeat is answered with the first answer and runs nothing.
      config: { idempotency: { required: true } },
      schema: {
        tags: [tag],
        summary: "Send a draft to its audience",
        operationId: "sendBroadcast",
        description:
          "Takes the draft out of `DRAFT` and queues its fan-out, which writes a delivery " +
          "per person and paces them at the channel's rate; with `scheduledAt` in the future " +
          "it starts then. Requires an `Idempotency-Key` and a FRESH step-up. Of two sends " +
          "at once, one is 409 `broadcast.not_a_draft`. Refused (409) while the class's " +
          "notification event is switched off, the kind's feature is off, or the kill switch " +
          "is thrown.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        response: {
          202: broadcastSendResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          503: errorRef,
        },
      },
    },
    postBroadcastSend,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/cancel",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.process", "POST /admin/broadcasts/:id/cancel"),
        instanceOnly("broadcasts.process", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "Stop a broadcast that has not finished",
        operationId: "cancelBroadcast",
        description:
          "No further delivery is written or sent: every one still waiting is closed as " +
          "skipped, and the counts say how many had gone. A message in a provider's hands at " +
          "that instant goes. Asked again, it answers the broadcast as it stands. 409 " +
          "`broadcast.not_cancellable` for a draft and for one that already finished.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        response: {
          200: broadcastCancelResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postBroadcastCancel,
  );

  fastify.get<{ Params: { id: string }; Querystring: BroadcastDeliveriesQuery }>(
    "/:id/deliveries",
    {
      onRequest: [
        fastify.requirePermission("broadcasts.view", "GET /admin/broadcasts/:id/deliveries"),
        instanceOnly("broadcasts.view", "broadcast.instance_only"),
      ],
      schema: {
        tags: [tag],
        summary: "List a broadcast's failures (by cursor)",
        operationId: "listBroadcastDeliveries",
        description:
          "The deliveries that did not go, newest first: the failures by default, each with " +
          "the provider's class of what ended it, or with `status=SKIPPED` the people passed " +
          "over and why. A person is named by their account's id, never by an address.",
        "x-stability": STABILITY,
        security: sec,
        params: broadcastIdParamsSchema,
        querystring: broadcastDeliveriesQuerySchema,
        response: {
          200: broadcastDeliveriesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getBroadcastDeliveries,
  );
}
