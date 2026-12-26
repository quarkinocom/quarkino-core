import { rateLimitAddress } from "../../services/security/rate-limit-address.js";
import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import type { ChannelKind } from "../../services/notifications/channels/kinds.js";
import {
  getTemplate,
  previewTemplate,
  putTemplate,
  resetTemplate,
  testSendTemplate,
} from "../../controllers/notifications/admin-notification-template.controller.js";
import {
  audienceQuerySchema,
  previewResponseSchema,
  previewTemplateBodySchema,
  resetTemplateBodySchema,
  saveTemplateBodySchema,
  templateParamsSchema,
  templateResponseSchema,
  testSendBodySchema,
  testSendResponseSchema,
} from "../../models/notifications/notification.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Admin editing of a notification event's message copy, per channel + audience.
 * Bodies are sanitized and variable-validated on save (the T10.5 guards), can be
 * previewed safely (no send), and reset to the code-seeded default. Guarded by
 * `notifications:manage` and audited.
 */
export default function adminNotificationTemplateRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_view = fastify.requirePermission("notifications.view", "notifications.view");
  const can_edit = instanceWrite(fastify, "notifications.edit", "notifications.edit");
  const can_create = instanceWrite(fastify, "notifications.create", "notifications.create");

  const tag = "admin-notifications";
  const sec = [{ cookieAuth: [] }];
  type Params = { key: string; channelKind: ChannelKind };

  fastify.get<{ Params: Params; Querystring: { audience: NotificationAudience; locale?: string } }>(
    "/:key/templates/:channelKind",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get an event's template (subject/body + allowed variables)",
        operationId: "getNotificationTemplate",
        security: sec,
        params: templateParamsSchema,
        querystring: audienceQuerySchema,
        response: {
          200: templateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getTemplate,
  );

  fastify.put<{
    Params: Params;
    Body: { audience: NotificationAudience; locale?: string; subject: string; body: string };
  }>(
    "/:key/templates/:channelKind",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Save an event's template (sanitized + variable-validated)",
        operationId: "saveNotificationTemplate",
        security: sec,
        params: templateParamsSchema,
        body: saveTemplateBodySchema,
        response: {
          200: templateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putTemplate,
  );

  fastify.post<{ Params: Params; Body: { audience: NotificationAudience; locale?: string } }>(
    "/:key/templates/:channelKind/reset",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Reset an event's template to the seeded default",
        operationId: "resetNotificationTemplate",
        security: sec,
        params: templateParamsSchema,
        body: resetTemplateBodySchema,
        response: {
          200: templateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    resetTemplate,
  );

  fastify.post<{
    Params: Params;
    Body: { audience: NotificationAudience; locale?: string; subject?: string; body?: string };
  }>(
    "/:key/templates/:channelKind/preview",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Render a safe preview from sample context (no send)",
        operationId: "previewNotificationTemplate",
        security: sec,
        params: templateParamsSchema,
        body: previewTemplateBodySchema,
        response: {
          200: previewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    previewTemplate,
  );

  fastify.post<{ Params: Params; Body: { audience: NotificationAudience; locale?: string } }>(
    "/:key/templates/:channelKind/test-send",
    {
      onRequest: can_create,
      // Per OPERATOR, not per IP (#343 AC5). This one costs money and reaches a
      // real gateway, so the ceiling is low: an operator checks a template a
      // handful of times while editing it, and anything above that is a loop.
      config: { rateLimit: { max: 5, timeWindow: "1 minute", keyGenerator: perOperator } },
      schema: {
        tags: [tag],
        summary: "Send one real test message to yourself on this channel",
        operationId: "testSendNotificationTemplate",
        description:
          "The destination is read server-side from the acting operator's own VERIFIED address " +
          "or account — there is no destination field, and a request carrying one is refused by " +
          "the schema. Counted in the usage ledger like any other message and marked as a test, " +
          "so it does not appear in delivery analytics.",
        security: sec,
        params: templateParamsSchema,
        body: testSendBodySchema,
        response: {
          200: testSendResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    testSendTemplate,
  );
}

/**
 * The rate-limit key for a test send: the account, not the address.
 *
 * Operators share an office IP, and one of them testing a template should not
 * spend another's allowance.
 */
function perOperator(request: { adminUser?: { id: string } | null; ip: string }): string {
  return request.adminUser?.id ?? rateLimitAddress(request.ip);
}
