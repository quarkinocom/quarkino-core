import type { FastifyInstance } from "fastify";
import {
  adminCreatePaymentMethod,
  adminGetPaymentMethod,
  adminListPaymentMethods,
  adminRestorePaymentMethod,
  adminTrashPaymentMethod,
  adminUpdatePaymentMethod,
} from "../../controllers/payments/payment-method.controller.js";
import {
  paymentMethodCreateBodySchema,
  paymentMethodIdParamsSchema,
  paymentMethodListQuerySchema,
  paymentMethodListResponseSchema,
  paymentMethodResponseSchema,
  paymentMethodUpdateBodySchema,
} from "../../models/payments/payment-method.schemas.js";
import { instanceOnly } from "../../plugins/instance-guard.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PaymentMethodInput } from "../../services/payments/payment-method.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Admin payment methods / "paths" (M29 T29.25) — configured provider instances
 * with encrypted, write-only credentials. Gated on `settings:manage`: how the
 * store takes money is a store-configuration concern.
 */
export default function adminPaymentMethodRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  // A gateway's account, its credentials and what it holds are the instance's
  // (#222): a role inside one organisation neither reads nor changes them.
  const forTheInstance = (permission: string) =>
    instanceOnly(permission, "payment.methods_instance_only");
  const can_list = [
    fastify.requirePermission("payment_methods.list", "payment_methods.list"),
    forTheInstance("payment_methods.list"),
  ];
  const can_create = [
    fastify.requirePermission("payment_methods.create", "payment_methods.create"),
    forTheInstance("payment_methods.create"),
  ];
  const can_view = [
    fastify.requirePermission("payment_methods.view", "payment_methods.view"),
    forTheInstance("payment_methods.view"),
  ];
  const can_edit = [
    fastify.requirePermission("payment_methods.edit", "payment_methods.edit"),
    forTheInstance("payment_methods.edit"),
  ];
  const can_destroy = [
    fastify.requirePermission("payment_methods.destroy", "payment_methods.destroy"),
    forTheInstance("payment_methods.destroy"),
  ];

  const secured = { cookieAuth: [] };
  const tags = ["admin-payments"];

  fastify.get<{ Querystring: { offline?: boolean; trashed?: boolean } & PageRequest }>(
    "/methods",
    {
      onRequest: can_list,
      schema: {
        tags,
        summary: "List payment methods (+ registered providers) by online/offline/trash",
        operationId: "listPaymentMethods",
        security: [secured],
        querystring: paymentMethodListQuerySchema,
        response: {
          200: paymentMethodListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    adminListPaymentMethods,
  );

  fastify.post<{ Body: PaymentMethodInput & { key: string; title: string; providerKey: string } }>(
    "/methods",
    {
      onRequest: can_create,
      schema: {
        tags,
        summary: "Create a payment method",
        operationId: "createPaymentMethod",
        security: [secured],
        body: paymentMethodCreateBodySchema,
        response: {
          201: paymentMethodResponseSchema,
          400: errorRef,
          409: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    adminCreatePaymentMethod,
  );

  fastify.get<{ Params: { id: string } }>(
    "/methods/:id",
    {
      onRequest: can_view,
      schema: {
        tags,
        summary: "Read one payment method",
        operationId: "getPaymentMethod",
        security: [secured],
        params: paymentMethodIdParamsSchema,
        response: { 200: paymentMethodResponseSchema, 404: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    adminGetPaymentMethod,
  );

  fastify.patch<{ Params: { id: string }; Body: PaymentMethodInput }>(
    "/methods/:id",
    {
      onRequest: can_edit,
      schema: {
        tags,
        summary: "Update a payment method",
        operationId: "updatePaymentMethod",
        security: [secured],
        params: paymentMethodIdParamsSchema,
        body: paymentMethodUpdateBodySchema,
        response: {
          200: paymentMethodResponseSchema,
          400: errorRef,
          404: errorRef,
          409: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    adminUpdatePaymentMethod,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/methods/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags,
        summary: "Move a payment method to the trash (soft delete)",
        operationId: "trashPaymentMethod",
        security: [secured],
        params: paymentMethodIdParamsSchema,
        response: { 200: paymentMethodResponseSchema, 404: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    adminTrashPaymentMethod,
  );

  fastify.post<{ Params: { id: string } }>(
    "/methods/:id/restore",
    {
      onRequest: can_destroy,
      schema: {
        tags,
        summary: "Restore a payment method from the trash",
        operationId: "restorePaymentMethod",
        security: [secured],
        params: paymentMethodIdParamsSchema,
        response: { 200: paymentMethodResponseSchema, 404: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    adminRestorePaymentMethod,
  );
}
