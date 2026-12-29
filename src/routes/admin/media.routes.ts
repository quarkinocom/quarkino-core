import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  deleteMediaById,
  getMediaById,
  getMediaFolders,
  getMediaList,
  getOrphanAssets,
  getMediaUsagesById,
  patchMediaMetadata,
  postMediaRescan,
  postEditorMedia,
  postMedia,
  putMediaFocalPoint,
  putMediaPoster,
  postMediaPrivateLink,
} from "../../controllers/media/media-admin.controller.js";
import {
  assetFoldersQuerySchema,
  assetFoldersResponseSchema,
  assetListResponseSchema,
  assetMetadataBodySchema,
  assetResponseSchema,
  assetUsagesResponseSchema,
  deleteMediaQuerySchema,
  editorMediaResponseSchema,
  focalPointBodySchema,
  idParamsSchema,
  listMediaQuerySchema,
  orphanAssetsQuerySchema,
  orphanAssetsResponseSchema,
  posterBodySchema,
  privateLinkBodySchema,
  privateLinkResponseSchema,
} from "../../models/media/media.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { AssetMetadataPatch, ListMediaParams } from "../../services/media/media.service.js";

/**
 * Admin media library. Uploads run through the pipeline (images) or are stored
 * as-is (videos); every route is admin-guarded. Media is served publicly via
 * the /media proxy, never a raw bucket URL.
 */
export default function adminMediaRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_create = fastify.requirePermission("media.create", "media.create");
  const can_list = fastify.requirePermission("media.list", "media.list");
  const can_view = fastify.requirePermission("media.view", "media.view");
  const can_destroy = fastify.requirePermission("media.destroy", "media.destroy");
  const can_edit = fastify.requirePermission("media.edit", "media.edit");
  const can_link = fastify.requirePermission("private_links.create", "private_links.create");

  fastify.post(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-media"],
        summary: "Upload an image, SVG, or video (multipart/form-data, field: file)",
        operationId: "uploadMedia",
        description:
          "Images are optimized to WebP variants (thumb/card/full); SVGs are sanitized and stored " +
          "as image/svg+xml (usable as menu icons); videos are stored as-is (upload web-ready " +
          "H.264 MP4 / WebM). Re-uploading identical bytes returns the existing asset.",
        security: [{ cookieAuth: [] }],
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "An image, an SVG or a video." },
        }),
        response: {
          201: assetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          415: errorRef,
          413: errorRef,
          422: errorRef,
          409: errorRef,
        },
      },
    },
    postMedia,
  );

  fastify.post(
    "/editor",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-media"],
        summary: "Upload media from the rich-text editor (multipart/form-data, field: file)",
        operationId: "uploadEditorMedia",
        description:
          "The ordinary upload (`POST /admin/media`) with a smaller answer: the same permission " +
          "(`media.create`), the same organisation, the same pipeline (WebP renditions, SVG " +
          "sanitising, de-duplication of identical bytes) and the same asset row, so the file " +
          "shows up in the media library like any other. It differs only in what it returns: " +
          "`{ assetId, kind, url }` and status 200, where the ordinary upload answers 201 with the " +
          "whole asset. `url` is the asset's default `url` (the WebP rendition of an image), the " +
          "address to put in an `<img src>` of a rich-text body. It does no more than that: no " +
          "renditions are made that the ordinary upload does not make, no scope or folder is " +
          "set, and nothing is attached or cleaned up. A body that embeds the `url` keeps the " +
          "asset out of the orphan report and refuses its delete, because the URL carries the " +
          "asset id. Use it when the editor needs only the address; use `POST /admin/media` when " +
          "the screen also needs the variants, the focal point or the alt text. Media lives on " +
          "our storage and is served via the /media proxy, never an external link.",
        security: [{ cookieAuth: [] }],
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: {
            name: "file",
            description: "An image, an SVG or a video, from the rich-text editor.",
          },
        }),
        response: {
          200: editorMediaResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          415: errorRef,
          413: errorRef,
          422: errorRef,
          409: errorRef,
        },
      },
    },
    postEditorMedia,
  );

  fastify.get<{ Querystring: ListMediaParams }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-media"],
        summary: "List media assets (paginated, filterable by kind)",
        operationId: "listMedia",
        security: [{ cookieAuth: [] }],
        querystring: listMediaQuerySchema,
        response: { 200: assetListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getMediaList,
  );

  /**
   * Assets nothing references (M56 T56.4, #212).
   *
   * BEFORE `/:id`, or "orphans" is parsed as an asset id and the route never
   * runs — Fastify matches a static segment ahead of a parametric one, but only
   * because it is declared, and a reader moving these two would not be told.
   *
   * A report and no delete action, deliberately: an unreferenced asset is
   * either dead weight or a bug, and the numbers from a real instance are what
   * say which. A button comes after somebody has read it, if at all.
   */
  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/orphans",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-media"],
        summary: "Assets no record references, older than the grace period",
        operationId: "listOrphanMedia",
        description:
          "Counts `Asset` ROWS that nothing points at — six foreign keys and the asset ids " +
          "embedded in content JSON, which is the same rule the delete guard reads. It does NOT " +
          "count storage objects with no asset row: the transfer engine writes export files that " +
          "are deliberately not assets. Rows younger than the grace period are excluded, because " +
          "an upload whose form is still open is legitimately unattached.",
        security: [{ cookieAuth: [] }],
        querystring: orphanAssetsQuerySchema,
        response: { 200: orphanAssetsResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getOrphanAssets,
  );

  /** BEFORE `/:id`, like `/orphans`: a static segment must be declared ahead of the parameter. */
  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/folders",
    {
      onRequest: can_list,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-media"],
        summary: "The folders in use, with how many assets each holds",
        operationId: "listMediaFolders",
        description:
          "A folder is a label an operator put on assets, not a row: the list is read off the " +
          "assets, so a folder nothing is filed in is not here. For a picker beside the " +
          "`folder` filter and the `folder` of `PATCH /admin/media/{id}`.",
        security: [{ cookieAuth: [] }],
        querystring: assetFoldersQuerySchema,
        response: { 200: assetFoldersResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getMediaFolders,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-media"],
        summary: "Get a media asset",
        operationId: "getMedia",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          200: withLabelsOnDetail(assetResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getMediaById,
  );

  fastify.post<{ Params: { id: string }; Body: { variant?: string } }>(
    "/:id/private-link",
    {
      onRequest: can_link,
      schema: {
        tags: ["admin-media"],
        summary: "Mint a signed, short-lived link to a private file",
        operationId: "mintMediaPrivateLink",
        description:
          "#158 E. Asks for `private_links.create` and for the permission of the content the " +
          "file belongs to (a claim's evidence, `claims.list`; a comment's attachment, " +
          "`ugc.view`; anything else, `media.view`), in the file's organisation. A file the " +
          "operator may not open is 404, as on the public route. A case document, a " +
          "submission's file and a payment receipt are 409: each is opened from its own record. " +
          "So is a file whose malware check is not done (`media.private_link_being_checked`) or " +
          "did not pass (`media.private_link_withheld`).",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: privateLinkBodySchema,
        response: {
          201: privateLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postMediaPrivateLink,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/usages",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-media"],
        summary: "List every record this asset is attached to",
        operationId: "listMediaUsages",
        description:
          "What a deletion has to answer for (M36 T36.2c). An operator told they cannot delete " +
          "an asset needs to know where it is; hunting for it by hand through six domains is how " +
          "people learn to pass `force` reflexively.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          200: assetUsagesResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getMediaUsagesById,
  );

  fastify.patch<{ Params: { id: string }; Body: AssetMetadataPatch }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-media"],
        summary: "Edit an asset's alt text, title, caption and folder",
        operationId: "updateMediaMetadata",
        description:
          "What a person writes about a file, never the file: its bytes, name and renditions are " +
          "not touched. `altText`, `title` and `caption` are maps of locale to text; a map that " +
          "is sent replaces the stored one (a locale left out is removed), a property that is " +
          "not sent is left alone. A locale the instance has not enabled is a 422 naming it. " +
          "`folder` is a label, and null or blank returns the asset to the root. The audit log " +
          "records the fields that changed, not the texts.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: assetMetadataBodySchema,
        response: {
          200: assetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchMediaMetadata,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/rescan",
    {
      onRequest: can_edit,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-media"],
        summary: "Check a file for malware again",
        operationId: "rescanMedia",
        description:
          "For a file whose check failed (`scan.status` `FAILED`) or was never made (`SKIPPED`). It " +
          "goes back to `PENDING` and is served to nobody until the verdict, which the worker " +
          "writes. 409 `media.rescan_not_needed` in any other state, `details.status` saying " +
          "which, and 409 `media.scanning_off` while the instance checks nothing.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          202: assetResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postMediaRescan,
  );

  fastify.put<{ Params: { id: string }; Body: { focalPoint: { x: number; y: number } | null } }>(
    "/:id/focal-point",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-media"],
        summary: "Set or clear an image's focal point",
        operationId: "setMediaFocalPoint",
        description:
          "The hotspot a crop should keep, as fractions of the original (M60 T60.8). Renditions " +
          "that crop — the ones with a height — are rebuilt around it; width-only renditions are " +
          "untouched, byte for byte, because nothing about them depends on where the subject is. " +
          "`focalPoint: null` clears it, which is not the same as sending 0.5/0.5.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: focalPointBodySchema,
        response: {
          200: assetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // The rebuild runs the image pipeline again, which refuses a source it
          // can no longer decode and one whose dimensions exceed the caps — both
          // 422. Nothing here reads a multipart body, so neither 413 nor 415 is
          // reachable; they were declared from a status table read off the error
          // classes' NAMES rather than their constructors.
          422: errorRef,
        },
      },
    },
    putMediaFocalPoint,
  );

  fastify.put<{ Params: { id: string }; Body: { posterAssetId: string | null } }>(
    "/:id/poster",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-media"],
        summary: "Set or clear a video's poster",
        operationId: "setMediaPoster",
        description:
          "Links an IMAGE asset as the image a player shows before the video plays (#1129). The " +
          "client supplies it: a frame captured in the browser, or an uploaded image. Nothing is " +
          "extracted from the video on the server, and neither asset's bytes change. The poster " +
          "must be in your organisation and must have the video's privacy, because a poster " +
          "shows what the video shows. `posterAssetId: null` clears it. Deleting the poster " +
          "image later leaves the video without one.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: posterBodySchema,
        response: {
          200: assetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    putMediaPoster,
  );

  fastify.delete<{ Params: { id: string }; Querystring: { force?: boolean } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-media"],
        summary: "Delete a media asset (refused while anything is attached to it)",
        operationId: "deleteMedia",
        description:
          "Refused, not cascaded (M36 D36.2): the response names how many records still use the " +
          "asset, and `GET /admin/media/{id}/usages` says which. `force=true` proceeds and is " +
          "recorded in the audit log, so choosing it leaves a trace.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        querystring: deleteMediaQuerySchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteMediaById,
  );
}
