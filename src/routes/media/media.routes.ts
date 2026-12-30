import type { FastifyInstance } from "fastify";
import { refusalAsPage } from "../../controllers/media/refusal-page.js";
import { streamAsset, streamPrivateAsset } from "../../controllers/media/media.controller.js";
import {
  mediaProxyParamsSchema,
  mediaVariantParamsSchema,
  privateLinkParamsSchema,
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

  // #158 E: one private file, through a link an operator minted. A static
  // segment, so it wins over `/:assetId/:variant`.
  fastify.get<{ Params: { token: string } }>(
    "/private/:token",
    {
      onSend: refusalAsPage,
      schema: {
        tags: ["media"],
        summary: "Download a private file through a signed, short-lived link",
        operationId: "streamPrivateMedia",
        description:
          "The link is minted by `POST /admin/media/{id}/private-link` and is the whole " +
          "credential: no session is asked for. Never cached; audited in the minter's name, and a " +
          "file a person sent is answered 503 when that record cannot be written. " +
          "Every failure, an expired, altered or foreign link included, is the same 404. A browser " +
          "that asks for `text/html` gets a refusal as a small page in its language, with the same " +
          "status; every other caller the usual envelope.",
        params: privateLinkParamsSchema,
        response: {
          200: fileResponse(ANY_MEDIA, "The file's bytes, under its own type."),
          404: errorRef,
          503: errorRef,
        },
      },
    },
    streamPrivateAsset,
  );
}
