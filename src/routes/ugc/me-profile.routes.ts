import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { myProfileResponseSchema, ownProfileSchema } from "../../models/ugc/ugc.schemas.js";
import {
  getMyPublicProfile,
  putMyPublicProfile,
} from "../../controllers/ugc/profile.controller.js";
import type { PublicProfileInput } from "../../services/ugc/ugc-profile.service.js";

const putBodySchema = {
  type: "object",
  required: ["handle"],
  additionalProperties: false,
  properties: {
    handle: { type: "string", minLength: 3, maxLength: 30 },
    displayName: { type: ["string", "null"], maxLength: 100 },
    bio: { type: ["string", "null"], maxLength: 1000 },
    avatarAssetId: { type: ["string", "null"] },
    isPublic: { type: "boolean" },
  },
} as const;

/**
 * The signed-in user's opt-in public profile (M24 T24.7). Any free-text change
 * re-enters moderation; the handle is unique + reserved-word checked.
 */
export default function meProfileRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/public",
    {
      schema: {
        tags: ["profile"],
        summary: "Get my public profile (null if I haven't opted in)",
        operationId: "getMyPublicProfile",
        security: [{ cookieAuth: [] }],
        response: { 200: myProfileResponseSchema, 401: errorRef },
      },
    },
    getMyPublicProfile,
  );

  fastify.put<{ Body: PublicProfileInput }>(
    "/public",
    {
      schema: {
        tags: ["profile"],
        summary: "Create / update my public profile (re-enters moderation)",
        operationId: "setMyPublicProfile",
        security: [{ cookieAuth: [] }],
        body: putBodySchema,
        response: {
          200: ownProfileSchema,
          400: errorRef,
          401: errorRef,
          409: errorRef,
          // #1092 — the avatar must be an image the caller may use.
          422: errorRef,
        },
      },
    },
    putMyPublicProfile,
  );
}
