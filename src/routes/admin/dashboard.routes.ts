import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  dashboardQuerySchema,
  dashboardResponseSchema,
  saveLayoutBodySchema,
  savedLayoutResponseSchema,
  singleWidgetQuerySchema,
  composedWidgetSchema,
  widgetCatalogResponseSchema,
} from "../../models/dashboard/dashboard.schemas.js";
import {
  getDashboard,
  getSingleWidget,
  getWidgetCatalog,
  putDashboardLayout,
} from "../../controllers/dashboard/admin-dashboard.controller.js";

/**
 * The per-admin dashboard surface (M19). Any authenticated admin may open it;
 * per-widget capability is enforced inside the registry/service (catalog filter,
 * compose skip, save 403), so a lower-privilege admin simply sees fewer widgets.
 * Every response is `private` (never shared-cached).
 */
export default function adminDashboardRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get(
    "/",
    {
      schema: {
        tags: ["admin-dashboard"],
        summary: "The admin's dashboard: layout with each widget's resolved data",
        operationId: "getDashboard",
        security: [{ cookieAuth: [] }],
        querystring: dashboardQuerySchema,
        response: {
          200: dashboardResponseSchema,
          304: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getDashboard,
  );

  fastify.get(
    "/widgets",
    {
      schema: {
        tags: ["admin-dashboard"],
        summary: "The widget catalog the admin may add (capability-filtered)",
        operationId: "listDashboardWidgets",
        security: [{ cookieAuth: [] }],
        response: { 200: widgetCatalogResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getWidgetCatalog,
  );

  fastify.get(
    "/widgets/:key",
    {
      schema: {
        tags: ["admin-dashboard"],
        summary: "Resolve a single widget (the card refresh button)",
        operationId: "getDashboardWidget",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string" } },
        },
        querystring: singleWidgetQuerySchema,
        response: {
          200: composedWidgetSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSingleWidget,
  );

  fastify.put(
    "/layout",
    {
      schema: {
        tags: ["admin-dashboard"],
        summary: "Save the admin's dashboard arrangement",
        operationId: "saveDashboardLayout",
        security: [{ cookieAuth: [] }],
        body: saveLayoutBodySchema,
        response: {
          200: savedLayoutResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          // An `items[].widgetKey` the registry does not hold (#932).
          422: errorRef,
        },
      },
    },
    putDashboardLayout,
  );
}
