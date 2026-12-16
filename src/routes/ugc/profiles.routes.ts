import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { publicProfileSchema } from "../../models/ugc/ugc.schemas.js";
import { getProfileByHandle } from "../../controllers/ugc/profile.controller.js";

/**
 * Public user profiles (M24 T24.7), mounted under `/profiles`. Only an APPROVED
 * + public profile resolves; everything else is 404. No email or internal id
 * ever appears in the payload.
 */
/** Named so the filter-contract rule can resolve it — see `admin/ugc.routes.ts`. */
const profilePostsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
  },
} as const;

export default function profilesRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { handle: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:handle",
    {
      schema: {
        tags: ["profiles"],
        summary: "A public profile + a page of the user's approved UGC",
        operationId: "getPublicProfile",
        params: {
          type: "object",
          required: ["handle"],
          additionalProperties: false,
          properties: { handle: { type: "string" } },
        },
        querystring: profilePostsQuerySchema,
        response: {
          200: publicProfileSchema,
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getProfileByHandle,
  );
}
