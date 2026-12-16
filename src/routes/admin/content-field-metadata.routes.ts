import type { FastifyInstance } from "fastify";
import {
  getContentFieldMetadata,
  getSpecFieldMetadata,
} from "../../controllers/content/field-metadata.controller.js";
import {
  metadataKeyParamsSchema,
  metadataResponses,
} from "../../models/fields/metadata.schemas.js";

/**
 * What a content type's fields and a spec form's keys ARE, in the one shape
 * (M35 T35.3a): content's two field-metadata surfaces, mounted at
 * `/admin/field-metadata` beside the kernel's (M76 T76.2, #1288). One route per
 * surface, each gated statically on that surface's own READ permission, for
 * the reason `field-metadata.routes.ts` gives.
 */
export default function adminContentFieldMetadataRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { key: string } }>(
    "/content/:key",
    {
      onRequest: fastify.requirePermission("content_types.view", "content_types.view"),
      schema: {
        tags: ["admin-field-metadata"],
        summary: "Field metadata for a content type",
        operationId: "getContentTypeFieldMetadata",
        security: [{ cookieAuth: [] }],
        params: metadataKeyParamsSchema,
        response: metadataResponses,
      },
    },
    getContentFieldMetadata,
  );

  fastify.get<{ Params: { key: string } }>(
    "/spec/:key",
    {
      onRequest: fastify.requirePermission("specs.view", "specs.view"),
      schema: {
        tags: ["admin-field-metadata"],
        summary: "Field metadata for a spec form",
        operationId: "getSpecFormFieldMetadata",
        security: [{ cookieAuth: [] }],
        params: metadataKeyParamsSchema,
        response: metadataResponses,
      },
    },
    getSpecFieldMetadata,
  );
}
