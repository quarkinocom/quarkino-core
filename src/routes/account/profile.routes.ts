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
          "`phone` is `@unique`, so a number another account holds is refused with 400 " +
          "`account.phone_in_use`. Changing the number is METERED per account (#870): the " +
          "status of that refusal is a lookup for whether a given number has an account here, " +
          "and the ceiling makes the probe cost something. It narrows the signal rather than " +
          "closing it — closing it needs the two-phase shape the email change uses, which for a " +
          "phone number needs a verification flow this product does not have yet.",
        security: [{ cookieAuth: [] }],
        body: updateProfileBodySchema,
        response: {
          200: profileResponseSchema,
          400: errorRef,
          401: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    patchMyProfile,
  );
}
