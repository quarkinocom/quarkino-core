import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  deleteCouponHandler,
  getCouponById,
  getCouponRuleTypes,
  getCoupons,
  patchCoupon,
  postCoupon,
} from "../../controllers/coupon/admin-coupon.controller.js";
import {
  couponIdParamsSchema,
  couponListResponseSchema,
  couponRuleTypeListResponseSchema,
  couponResponseSchema,
  createCouponBodySchema,
  updateCouponBodySchema,
} from "../../models/coupon/coupon.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { couponListQuerySchema } from "../../models/coupon/coupon.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type {
  CreateCouponBody,
  UpdateCouponBody,
} from "../../services/coupon/coupon-admin.service.js";

/**
 * Admin coupon management. Every route is admin-guarded. A duplicate code → 409;
 * an invalid rule (unknown type / bad config) → 400 (validated by the coupon
 * rule registry).
 */
export default function adminCouponRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("coupons.list", "coupons.list");
  const can_create = fastify.requirePermission("coupons.create", "coupons.create");
  const can_view = fastify.requirePermission("coupons.view", "coupons.view");
  const can_edit = fastify.requirePermission("coupons.edit", "coupons.edit");
  const can_destroy = fastify.requirePermission("coupons.destroy", "coupons.destroy");

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: can_list,
      config: { listCounts: { on: { isActive: true }, off: { isActive: false } } },
      schema: {
        tags: ["admin-coupons"],
        summary: "List coupons (paginated)",
        operationId: "listCoupons",
        querystring: couponListQuerySchema,
        security: [{ cookieAuth: [] }],
        response: { 200: couponListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getCoupons,
  );

  fastify.get(
    "/rule-types",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-coupons"],
        summary: "The coupon rule types, each with its typed settings",
        operationId: "listCouponRuleTypes",
        description:
          "Every rule type the instance registers, a module's included, with the settings a rule of " +
          "that type takes: `kind`, `required`, `min`/`max`, `options`, `unit`, `refersTo` and " +
          "`labelKey`, in the shape of the notification providers' `configFields`. Amounts " +
          "(`unit: minor`, `currency: order`) are in minor units of the order's currency. SCOPE's " +
          "lists hold entry ids of the content types keyed `product`, `collection` and `brand`; a " +
          "brand is its entry's id, not its name. FREE_SHIPPING is applied to the order by checkout " +
          "and the order desk. CUSTOMER_ALLOWLIST holds user ids: `GET /admin/users?ids=a,b` (at most 100) shows them as names. Never paginated: the list is the code's.",
        security: [{ cookieAuth: [] }],
        response: { 200: couponRuleTypeListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getCouponRuleTypes,
  );

  fastify.post<{ Body: CreateCouponBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-coupons"],
        summary: "Create a coupon (code unique; rules validated by the registry)",
        operationId: "createCoupon",
        security: [{ cookieAuth: [] }],
        body: createCouponBodySchema,
        response: {
          201: couponResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postCoupon,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-coupons"],
        summary: "Get a coupon",
        operationId: "getCoupon",
        security: [{ cookieAuth: [] }],
        params: couponIdParamsSchema,
        response: {
          200: withLabelsOnDetail(couponResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getCouponById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateCouponBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-coupons"],
        summary: "Update a coupon",
        operationId: "updateCoupon",
        security: [{ cookieAuth: [] }],
        params: couponIdParamsSchema,
        body: updateCouponBodySchema,
        response: {
          200: couponResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchCoupon,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-coupons"],
        summary: "Delete a coupon",
        operationId: "deleteCoupon",
        security: [{ cookieAuth: [] }],
        params: couponIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteCouponHandler,
  );
}
