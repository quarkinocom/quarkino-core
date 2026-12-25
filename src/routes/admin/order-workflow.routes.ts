import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteOrderStateRoute,
  deleteOrderTransitionRoute,
  getOrderWorkflow,
  putOrderState,
  putOrderTransition,
} from "../../controllers/order/order-workflow.controller.js";
import {
  orderStateBodySchema,
  orderTransitionBodySchema,
  orderWorkflowKeyParamsSchema,
  orderWorkflowResponseSchema,
} from "../../models/order/order-workflow.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  OrderStateWrite,
  OrderTransitionWrite,
} from "../../services/order/workflow/workflow-admin.service.js";

/**
 * The order lifecycle, as an editable graph (M29 T29.13).
 *
 * 🔒 Two different capabilities on purpose: **reading** the workflow is
 * `orders:manage` (an order screen cannot render a state list without it),
 * while **rewiring** it is `settings:manage` — changing what an order can do
 * is a configuration decision, not a fulfillment one.
 */
export default function adminOrderWorkflowRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-order-workflow";
  const sec = [{ cookieAuth: [] }];
  const editing = {
    onRequest: instanceWrite(fastify, "order_workflow.config", "PUT /admin/order-workflow/*"),
  };

  fastify.get(
    "/",
    {
      onRequest: fastify.requirePermission("order_workflow.view", "GET /admin/order-workflow"),
      schema: {
        tags: [tag],
        summary: "Read the order workflow: states, transitions and the effect registry",
        operationId: "getOrderWorkflow",
        description:
          "`effects` is the CLOSED set of handlers a transition may name — data selects " +
          "behaviour from it and can never describe new behaviour. `problems` reports anything " +
          "incoherent about the current graph (an unreachable state, a duplicated move).",
        security: sec,
        response: { 200: orderWorkflowResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getOrderWorkflow,
  );

  fastify.put<{ Body: OrderStateWrite }>(
    "/states",
    {
      ...editing,
      schema: {
        tags: [tag],
        summary: "Create or update a state (by key)",
        operationId: "saveOrderWorkflowState",
        description:
          "The resulting GRAPH is validated, not just the state: an edit that orphans a state " +
          "or leaves no starting point is a 409 naming what went wrong.",
        security: sec,
        body: orderStateBodySchema,
        response: {
          200: orderWorkflowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    putOrderState,
  );

  fastify.delete<{ Params: { key: string } }>(
    "/states/:key",
    {
      ...editing,
      schema: {
        tags: [tag],
        summary: "Retire a state",
        operationId: "retireOrderWorkflowState",
        description:
          "Refused (409) while orders are sitting in it — move them first, so no customer's " +
          "order is stranded by accident.",
        security: sec,
        params: orderWorkflowKeyParamsSchema,
        response: {
          200: orderWorkflowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    deleteOrderStateRoute,
  );

  fastify.put<{ Body: OrderTransitionWrite }>(
    "/transitions",
    {
      ...editing,
      schema: {
        tags: [tag],
        summary: "Create or update a transition (by key)",
        operationId: "saveOrderWorkflowTransition",
        description:
          "Every effect key is checked against the registry; an unknown one is a 422 naming it, " +
          "so a typo can never become a transition that fails halfway through.",
        security: sec,
        body: orderTransitionBodySchema,
        response: {
          200: orderWorkflowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    putOrderTransition,
  );

  fastify.delete<{ Params: { key: string } }>(
    "/transitions/:key",
    {
      ...editing,
      schema: {
        tags: [tag],
        summary: "Remove a transition",
        operationId: "deleteOrderWorkflowTransition",
        security: sec,
        params: orderWorkflowKeyParamsSchema,
        response: {
          200: orderWorkflowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    deleteOrderTransitionRoute,
  );
}
