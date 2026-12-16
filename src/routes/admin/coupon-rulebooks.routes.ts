import type { FastifyInstance } from "fastify";
import {
  getRulebookById,
  getRulebooks,
  patchRulebook,
  postRulebook,
  postRulebookCodes,
  postRulebookPreview,
  postRulebookPublish,
} from "../../controllers/coupon/admin-rulebook.controller.js";
import {
  createRulebookBodySchema,
  mintCodesBodySchema,
  mintCodesResponseSchema,
  previewRulebookBodySchema,
  rulebookIdParamsSchema,
  rulebookListQuerySchema,
  rulebookListResponseSchema,
  rulebookPreviewResponseSchema,
  rulebookPublishResponseSchema,
  rulebookResponseSchema,
  updateRulebookBodySchema,
} from "../../models/coupon/rulebook.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type {
  CreateRulebookBody,
  MintCodesBody,
  PreviewRulebookBody,
  UpdateRulebookBody,
} from "../../services/coupon/rulebook-admin.service.js";

/**
 * Admin coupon rulebooks (M55 T55.4c, #555): the promotion behind the codes.
 *
 * The permissions are the whole design. Reading and editing a DRAFT is
 * `coupons.view` / `coupons.edit` — the same trust as running the code list,
 * because a draft is a document nobody can spend against. **Publishing is its
 * own permission**, because it changes what every code backed by the rulebook
 * is worth in one act, including codes already in customers' hands.
 *
 * Preview is `coupons.view`: it evaluates the draft the same caller may already
 * read, and writes nothing.
 */
export default function adminCouponRulebookRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("coupons.list", "coupons.list");
  const can_create = fastify.requirePermission("coupons.create", "coupons.create");
  const can_view = fastify.requirePermission("coupons.view", "coupons.view");
  const can_edit = fastify.requirePermission("coupons.edit", "coupons.edit");
  const can_publish = fastify.requirePermission("coupons.publish.create", "coupons.publish.create");

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-coupons"],
        summary: "List coupon rulebooks (paginated)",
        operationId: "listCouponRulebooks",
        querystring: rulebookListQuerySchema,
        security: [{ cookieAuth: [] }],
        response: { 200: rulebookListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getRulebooks,
  );

  fastify.post<{ Body: CreateRulebookBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-coupons"],
        summary: "Create a rulebook (its draft is not validated until publish)",
        operationId: "createCouponRulebook",
        security: [{ cookieAuth: [] }],
        body: createRulebookBodySchema,
        response: { 201: rulebookResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    postRulebook,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-coupons"],
        summary: "Get a rulebook, its draft and its published version",
        operationId: "getCouponRulebook",
        security: [{ cookieAuth: [] }],
        params: rulebookIdParamsSchema,
        response: { 200: rulebookResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getRulebookById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateRulebookBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-coupons"],
        summary: "Edit the draft (changes nothing anybody can redeem)",
        operationId: "updateCouponRulebook",
        security: [{ cookieAuth: [] }],
        params: rulebookIdParamsSchema,
        body: updateRulebookBodySchema,
        response: {
          200: rulebookResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchRulebook,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/publish",
    {
      onRequest: can_publish,
      schema: {
        tags: ["admin-coupons"],
        summary: "Publish the draft as the next immutable version",
        operationId: "publishCouponRulebook",
        security: [{ cookieAuth: [] }],
        params: rulebookIdParamsSchema,
        response: {
          201: rulebookPublishResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postRulebookPublish,
  );

  fastify.post<{ Params: { id: string }; Body: MintCodesBody }>(
    "/:id/coupons",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-coupons"],
        summary: "Mint several codes behind this rulebook, all or none",
        operationId: "mintRulebookCoupons",
        security: [{ cookieAuth: [] }],
        params: rulebookIdParamsSchema,
        body: mintCodesBodySchema,
        response: {
          201: mintCodesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postRulebookCodes,
  );

  fastify.post<{ Params: { id: string }; Body: PreviewRulebookBody }>(
    "/:id/preview",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-coupons"],
        summary: "Evaluate the DRAFT against a sample cart; writes nothing",
        operationId: "previewCouponRulebook",
        security: [{ cookieAuth: [] }],
        params: rulebookIdParamsSchema,
        body: previewRulebookBodySchema,
        response: {
          200: rulebookPreviewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postRulebookPreview,
  );
}
