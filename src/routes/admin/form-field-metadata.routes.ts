import type { FastifyInstance } from "fastify";
import { getFormFieldMetadata } from "../../controllers/form/field-metadata.controller.js";
import {
  metadataKeyParamsSchema,
  metadataResponses,
} from "../../models/fields/metadata.schemas.js";

/**
 * What a form's fields ARE, in the one shape (M35 T35.3a): engagement's
 * field-metadata surface, mounted at `/admin/field-metadata` beside the
 * kernel's (M76 T76.2, #1288), gated statically on `forms.view` for the reason
 * `field-metadata.routes.ts` gives.
 */
export default function adminFormFieldMetadataRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { key: string } }>(
    "/form/:key",
    {
      onRequest: fastify.requirePermission("forms.view", "forms.view"),
      schema: {
        tags: ["admin-field-metadata"],
        summary: "Field metadata for a form",
        operationId: "getFormFieldMetadata",
        security: [{ cookieAuth: [] }],
        params: metadataKeyParamsSchema,
        response: metadataResponses,
      },
    },
    getFormFieldMetadata,
  );
}
