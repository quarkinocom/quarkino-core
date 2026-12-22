import type { FastifyInstance } from "fastify";
import { streamAsset } from "../../controllers/media/media.controller.js";
import {
  mediaProxyParamsSchema,
  mediaVariantParamsSchema,
} from "../../models/media/media.schemas.js";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";

/**
 * Public media proxy. Streams an asset (or a named image variant) from object
 * storage through our own domain with an immutable, year-long cache — so the
 * bucket stays private and we own the headers. Read-only, no auth.
 */
export default function mediaRoutes(fastify: FastifyInstance) {
  const schema = {
    tags: ["media"],
    summary: "Stream a media asset or one of its variants",
    description:
      "Variant is one of webp/thumb/card/full (images) or omitted / `original` for the raw file.",
    params: mediaProxyParamsSchema,
    response: {
      200: fileResponse(ANY_MEDIA, "The asset's bytes, under its own type."),
      404: errorRef,
    },
  };

  fastify.get<{ Params: { assetId: string; variant?: string } }>(
    "/:assetId",
    // One schema, two operations: each spread names its own (#1132).
    {
      schema: {
        ...schema,
        operationId: "streamMedia",
        // 304: a variant revalidates by its ETag.
        response: { ...schema.response, 304: { type: "null" } },
      },
    },
    streamAsset,
  );
  fastify.get<{ Params: { assetId: string; variant?: string } }>(
    "/:assetId/:variant",
    {
      schema: {
        ...schema,
        operationId: "streamMediaVariant",
        params: mediaVariantParamsSchema,
        // 304: a variant revalidates by its ETag.
        response: { ...schema.response, 304: { type: "null" } },
      },
    },
    streamAsset,
  );
}
