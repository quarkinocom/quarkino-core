import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../../../plugins/instance-guard.js";
import {
  getSubscriberById,
  getSubscribers,
  getSubscribersExport,
  postSubscriberUnsubscribe,
} from "../controllers/admin-newsletter.controller.js";
import {
  subscriberExportQuerySchema,
  subscriberListQuerySchema,
  subscriberListResponseSchema,
  subscriberSchema,
  subscriberUnsubscribeBodySchema,
} from "../schemas/newsletter.schemas.js";
import { errorRef } from "../../../../models/common.schemas.js";
import type { ListSubscribersQuery } from "../services/newsletter-admin.service.js";

/**
 * Back-office newsletter management: view and segment subscribers by source +
 * consent status, and export the filtered set as CSV. Admin-guarded; the export
 * carries safe columns only (never the token hashes).
 */
export default function adminNewsletterRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = [
    fastify.requirePermission("newsletter.list", "newsletter.list"),
    instanceOnly("newsletter.list", "newsletter.instance_only"),
  ];
  // The CSV is the whole consent record in one file, so it is a grant of its
  // own: a role that may browse the list may not carry it away (F-061).
  const can_export = [
    fastify.requirePermission("newsletter.export", "newsletter.export"),
    instanceOnly("newsletter.export", "newsletter.instance_only"),
  ];

  const can_edit = [
    fastify.requirePermission("newsletter.edit", "newsletter.edit"),
    instanceOnly("newsletter.edit", "newsletter.instance_only"),
  ];

  const tag = "admin-newsletter";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: ListSubscribersQuery }>(
    "/subscribers",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List newsletter subscribers (filter by source + consent status)",
        operationId: "listNewsletterSubscribers",
        security: sec,
        querystring: subscriberListQuerySchema,
        response: {
          200: subscriberListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getSubscribers,
  );

  fastify.get<{ Params: { id: string } }>(
    "/subscribers/:id",
    {
      onRequest: can_list,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "One newsletter subscriber",
        description:
          "In the shape of its list row, under the list's permission. The list is the instance's, so the read has no organisation to narrow by. Never carries a token hash.",
        operationId: "getNewsletterSubscriber",
        security: sec,
        params: {
          type: "object",
          additionalProperties: false,
          properties: { id: { type: "string", minLength: 1 } },
          required: ["id"],
        },
        response: {
          200: subscriberSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSubscriberById,
  );

  fastify.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/subscribers/:id/unsubscribe",
    {
      onRequest: can_edit,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "Unsubscribe somebody who asked for it",
        description:
          "For a person who asked by another way than their link. The same end state as the link's: " +
          "`UNSUBSCRIBED`, and the account of that address no longer consents to marketing. The " +
          "reason is kept in the audit log with who did it. One who had already left is answered " +
          "as they are, and nothing is written. Nobody can be subscribed from here.",
        operationId: "unsubscribeNewsletterSubscriber",
        security: sec,
        params: {
          type: "object",
          additionalProperties: false,
          properties: { id: { type: "string", minLength: 1 } },
          required: ["id"],
        },
        body: subscriberUnsubscribeBodySchema,
        response: {
          200: subscriberSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postSubscriberUnsubscribe,
  );

  fastify.get<{ Querystring: ListSubscribersQuery }>(
    "/subscribers/export",
    {
      onRequest: can_export,
      schema: {
        tags: [tag],
        summary: "Export the filtered subscribers as CSV",
        operationId: "exportNewsletterSubscribers",
        security: sec,
        querystring: subscriberExportQuerySchema,
        response: {
          // Per-response content: the body is a CSV file, and a generated client
          // reads the declared type (#128).
          200: {
            description: "The CSV attachment.",
            content: { "text/csv": { schema: { type: "string" } } },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          503: errorRef,
        },
      },
    },
    getSubscribersExport,
  );
}
