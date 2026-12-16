import type { FastifyInstance } from "fastify";
import {
  getMyPreferences,
  patchMyPreferences,
} from "../../controllers/account/preferences.controller.js";
import {
  preferencesResponseSchema,
  updatePreferencesBodySchema,
} from "../../models/account/preferences.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { UpdatePreferencesBody } from "../../models/account/preferences.types.js";

/**
 * The account holder's own choices. Registered under the `/me` prefix, beside
 * the profile — a preference is not a profile FIELD, but it is answered on the
 * same screen and by the same person.
 *
 * Its own route file rather than an addition to `profile.routes.ts`: a route
 * file is owned by one M30 lane, and sharing one is what stops two lanes
 * running concurrently.
 */
export default function preferenceRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/preferences",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "List the authenticated user's preferences and what they mean",
        operationId: "listMyPreferences",
        security: [{ cookieAuth: [] }],
        response: { 200: preferencesResponseSchema, 401: errorRef },
      },
    },
    getMyPreferences,
  );

  fastify.patch<{ Body: UpdatePreferencesBody }>(
    "/preferences",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Set one or more preferences (unregistered keys are refused)",
        operationId: "updateMyPreferences",
        security: [{ cookieAuth: [] }],
        body: updatePreferencesBodySchema,
        response: { 200: preferencesResponseSchema, 400: errorRef, 401: errorRef, 422: errorRef },
      },
    },
    patchMyPreferences,
  );
}
