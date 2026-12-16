import type { FastifyInstance } from "fastify";
import {
  getMyNotificationPreferences,
  patchMyNotificationPreferences,
} from "../../controllers/account/notification-preferences.controller.js";
import {
  notificationPreferencesResponseSchema,
  updateNotificationPreferencesBodySchema,
  type UpdateNotificationPreferencesBody,
} from "../../models/account/notification-preferences.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * What reaches a person, per notification group and per channel (M51 #341).
 *
 * Its own route file beside `preferences.routes.ts` rather than an addition to
 * it. The two surfaces answer the same kind of question and have different
 * shapes — a flat bag of booleans against a group × channel matrix — and
 * merging them would mean one endpoint returning two unrelated response shapes.
 * A route file is also owned by one M30 lane, and sharing one is what stops two
 * lanes running concurrently.
 */
export default function notificationPreferenceRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/notification-preferences",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Every notification group, its channels, and what this person chose",
        operationId: "listMyNotificationPreferences",
        security: [{ cookieAuth: [] }],
        response: { 200: notificationPreferencesResponseSchema, 401: errorRef },
      },
    },
    getMyNotificationPreferences,
  );

  fastify.patch<{ Body: UpdateNotificationPreferencesBody }>(
    "/notification-preferences",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Set one or more group/channel switches (a mandatory group is refused)",
        operationId: "updateMyNotificationPreferences",
        security: [{ cookieAuth: [] }],
        body: updateNotificationPreferencesBodySchema,
        response: {
          200: notificationPreferencesResponseSchema,
          400: errorRef,
          401: errorRef,
          422: errorRef,
        },
      },
    },
    patchMyNotificationPreferences,
  );
}
