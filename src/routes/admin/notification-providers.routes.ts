import type { FastifyInstance } from "fastify";
import { providerCatalogueResponseSchema } from "../../models/notifications/notification.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { getProviderCatalogue } from "../../controllers/notifications/admin-notification-provider.controller.js";

/**
 * Which notification providers exist, per channel kind, and the settings each
 * takes (#135). Under the same permission as the channel list it feeds: the
 * form that creates a channel is drawn from it.
 */
export default function adminNotificationProviderRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const list = fastify.requirePermission(
    "notifications.list",
    "GET /admin/notifications/providers",
  );

  fastify.get(
    "/",
    {
      onRequest: list,
      schema: {
        tags: ["admin-notifications"],
        summary: "The notification providers per channel kind, with their typed settings",
        operationId: "listNotificationProviders",
        description:
          "Every provider an enabled module registers, grouped by channel kind, each with its " +
          "`configFields`: `kind` (`text`, `secret`, `number`, `boolean` or `select`), `required`, " +
          "`secret` (write-only: a channel's read answers `has<Field>` instead), `min`/`max` for " +
          "a number, `options` for a choice, `pattern` for a string (the source of the very " +
          "expression a save checks, with `patternMessageKey` naming the sentence for its shape) " +
          'and `labelKey` for the label. An optional field is cleared by sending `null` (or `""` ' +
          "for text). Each channel kind also carries `limits`: the length limits the render path " +
          "enforces (SMS: the body cut and what one part holds; chat: buttons and button data), " +
          "each `null` where nothing is enforced, as for push and inbox. The same declaration a " +
          "channel write is validated against. Never paginated: " +
          "the list is the code's, and an operator cannot add to it.",
        security: [{ cookieAuth: [] }],
        response: { 200: providerCatalogueResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getProviderCatalogue,
  );
}
