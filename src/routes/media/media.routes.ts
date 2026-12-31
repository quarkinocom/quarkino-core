import type { FastifyInstance } from "fastify";
import { refusalAsPage } from "../../controllers/media/refusal-page.js";
import { streamAsset, streamPrivateAsset } from "../../controllers/media/media.controller.js";
import {
  mediaNamedVariantParamsSchema,
  mediaProxyParamsSchema,
  mediaVariantParamsSchema,
  mediaVersionQuerySchema,
  privateLinkParamsSchema,
} from "../../models/media/media.schemas.js";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";

/**
 * The answer is one file for every reader, so it names no language and varies by
 * none (`locale.plugin.ts`), and a CDN keeps one copy of it.
 */
const SHARED_FILE = { sharedFile: true } as const;

type SizeRequest = {
  Params: { assetId: string; variant?: string; name?: string };
  Querystring: { v?: string };
};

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
      "Variant is one of webp/thumb/card/full (images) or omitted / `original` for the raw file. " +
      "The original is kept for a year; a size is too when `v` is its current version.",
    params: mediaProxyParamsSchema,
    response: {
      200: fileResponse(ANY_MEDIA, "The asset's bytes, under its own type."),
      404: errorRef,
    },
  };

  fastify.get<SizeRequest>(
    "/:assetId",
    // One schema, three operations: each spread names its own (#1132).
    {
      config: SHARED_FILE,
      schema: {
        ...schema,
        operationId: "streamMedia",
        // 304: a variant revalidates by its ETag.
        response: { ...schema.response, 304: { type: "null" } },
      },
    },
    streamAsset,
  );
  fastify.get<SizeRequest>(
    "/:assetId/:variant",
    {
      config: SHARED_FILE,
      schema: {
        ...schema,
        operationId: "streamMediaVariant",
        params: mediaVariantParamsSchema,
        querystring: mediaVersionQuerySchema,
        // 304: a variant revalidates by its ETag.
        response: { ...schema.response, 304: { type: "null" } },
      },
    },
    streamAsset,
  );

  // The same size under an address a person can read, which is the one the
  // answers give out. A GET alone, as every other route here.
  fastify.get<SizeRequest>(
    "/:assetId/:variant/:name",
    {
      config: SHARED_FILE,
      schema: {
        ...schema,
        summary: "Stream a size of a picture, under an address that names it",
        operationId: "streamNamedMediaVariant",
        description:
          "What `variants.<size>.url` is. `name` is for people and search engines, and any name " +
          "answers the same bytes; `v` is the size's version, and with it the answer is kept for a year.",
        params: mediaNamedVariantParamsSchema,
        querystring: mediaVersionQuerySchema,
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
