import type { FastifyInstance } from "fastify";
import { getMyProfile, patchMyProfile } from "../../controllers/account/profile.controller.js";
import { getMyProfileFieldMetadata } from "../../controllers/fields/metadata.controller.js";
import {
  profileResponseSchema,
  updateProfileBodySchema,
} from "../../models/account/profile.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { resourceFieldMetadataSchema } from "../../models/fields/metadata.schemas.js";
import type { UpdateProfileBody } from "../../models/account/profile.types.js";

/**
 * Authenticated user profile. Registered under the `/me` prefix (see
 * routes/index.ts) alongside the address book.
 */
export default function profileRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/profile",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Get the authenticated user's profile",
        operationId: "getMyProfile",
        security: [{ cookieAuth: [] }],
        response: { 200: profileResponseSchema, 401: errorRef },
      },
    },
    getMyProfile,
  );

  fastify.get(
    "/profile-fields",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The profile fields this account is asked, and which are required",
        operationId: "listMyProfileFields",
        description:
          "The same metadata shape the panel reads (M35), narrowed to what THIS account is asked " +
          "on the self-service surface, in the request's language. Labels and help fall back " +
          "requested locale → default locale → as authored.",
        security: [{ cookieAuth: [] }],
        response: { 200: resourceFieldMetadataSchema, 401: errorRef },
      },
    },
    getMyProfileFieldMetadata,
  );

  fastify.patch<{ Body: UpdateProfileBody }>(
    "/profile",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Update the authenticated user's profile (email is immutable)",
        operationId: "updateMyProfile",
        description:
          "A new `phone` is not written: it opens a pending change, confirmed by the code sent to " +
          "the new number (`POST /me/profile/phone/confirm`). Moving or removing the number " +
          "requires a recent re-authentication (step-up) and is otherwise 403 " +
          "`STEP_UP_REQUIRED`; every other edit, and a body that repeats the stored number, needs " +
          "none. Changing the number is METERED per account (#870). A number somebody else holds is " +
          "not told: the answer is the same as for a free one. A unique profile field whose value " +
          "somebody else holds is 409 `profile_field.value_taken`.",
        security: [{ cookieAuth: [] }],
        body: updateProfileBodySchema,
        response: {
          200: profileResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    patchMyProfile,
  );
}
