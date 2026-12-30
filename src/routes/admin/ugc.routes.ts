import type { FastifyInstance } from "fastify";
import { labelFilterQueryProperty, withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  adminUgcDetailSchema,
  adminUgcListSchema,
  adminUgcPostSchema,
  adminUgcProfileListSchema,
  adminUgcProfileSchema,
} from "../../models/ugc/ugc.schemas.js";
import {
  getUgcDetail,
  listAdminProfiles,
  listUgc,
  patchModerate,
  patchPrivate,
  patchProfileModerate,
  postAdminReply,
} from "../../controllers/ugc/admin-ugc.controller.js";

const listQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["PENDING", "APPROVED", "REJECTED", "SPAM"] },
    kind: { type: "string", enum: ["REVIEW", "COMMENT"] },
    entryId: { type: "string" },
    userId: { type: "string" },
    reportedOnly: { type: "boolean" },
    label: labelFilterQueryProperty,
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
  },
} as const;

/**
 * Named rather than inline so the filter-contract rule can resolve it: that
 * rule looks a querystring up BY NAME, and an anonymous literal reads to it as
 * "no querystring schema at all" — which is the report it gave this route the
 * day #922 made its response describable enough to be seen as a list.
 */
const profileQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["PENDING", "APPROVED", "REJECTED", "SPAM"] },
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
  },
} as const;

const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string" } },
} as const;

/**
 * The UGC moderation CRM (M24 T24.6). Every route requires `ugc:manage`; the
 * transitions are shared with the bulk runner so single + batch can't diverge.
 */
export default function adminUgcRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("ugc.list", "ugc.list");
  const can_view = fastify.requirePermission("ugc.view", "ugc.view");
  const can_process = fastify.requirePermission("ugc.process", "ugc.process");
  const can_edit = fastify.requirePermission("ugc.edit", "ugc.edit");

  fastify.get<{ Querystring: Record<string, unknown> }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-ugc"],
        summary: "List UGC for moderation (filter by status/kind/entry/user/reported)",
        operationId: "listUgcPosts",
        security: [{ cookieAuth: [] }],
        querystring: listQuerySchema,
        response: { 200: adminUgcListSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    listUgc,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-ugc"],
        summary: "A post's full detail: thread (any status) + reports + attachment",
        operationId: "getUgcPost",
        security: [{ cookieAuth: [] }],
        params: idParams,
        response: {
          200: withLabelsOnDetail(adminUgcDetailSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getUgcDetail,
  );

  fastify.patch<{
    Params: { id: string };
    Body: { status: "APPROVED" | "REJECTED" | "SPAM"; note?: string };
  }>(
    "/:id/moderate",
    {
      onRequest: can_process,
      schema: {
        tags: ["admin-ugc"],
        summary: "Approve / reject / spam a post (+ note → author notified + audit)",
        operationId: "moderateUgcPost",
        security: [{ cookieAuth: [] }],
        params: idParams,
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["APPROVED", "REJECTED", "SPAM"] },
            note: { type: "string", maxLength: 500 },
          },
        },
        response: {
          200: adminUgcPostSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchModerate,
  );

  fastify.post<{ Params: { id: string }; Body: { bodySource: string; bodyFormat?: string } }>(
    "/:id/reply",
    {
      onRequest: can_process,
      schema: {
        tags: ["admin-ugc"],
        summary: "Post an official (distinguished) admin reply",
        operationId: "replyToUgcPost",
        security: [{ cookieAuth: [] }],
        params: idParams,
        body: {
          type: "object",
          required: ["bodySource"],
          additionalProperties: false,
          properties: {
            bodySource: { type: "string", minLength: 1, maxLength: 20000 },
            bodyFormat: { type: "string", enum: ["plain", "markdown", "html"] },
          },
        },
        response: {
          201: adminUgcPostSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postAdminReply,
  );

  fastify.patch<{ Params: { id: string }; Body: { isPrivate: boolean } }>(
    "/:id/private",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-ugc"],
        summary: "Toggle a post's admin-only visibility",
        operationId: "setUgcPostPrivate",
        security: [{ cookieAuth: [] }],
        params: idParams,
        body: {
          type: "object",
          required: ["isPrivate"],
          additionalProperties: false,
          properties: { isPrivate: { type: "boolean" } },
        },
        response: {
          200: adminUgcPostSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // The author kept it private; only they may make it public (F-074).
          409: errorRef,
        },
      },
    },
    patchPrivate,
  );

  // --- Public-profile moderation (T24.7) -----------------------------------
  fastify.get<{
    Querystring: {
      status?: "PENDING" | "APPROVED" | "REJECTED" | "SPAM";
      page?: number;
      pageSize?: number;
    };
  }>(
    "/profiles",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-ugc"],
        summary: "List public profiles awaiting moderation",
        operationId: "listUgcProfiles",
        "x-instance-only": "all_orgs",
        description:
          "A public profile is one identity shown on every organisation's storefront, so this " +
          "queue is the instance's: an operator acting in root, or holding the permission with " +
          "`:all_orgs`. A tenant's moderator gets 403 (#957).",
        security: [{ cookieAuth: [] }],
        querystring: profileQuerySchema,
        response: { 200: adminUgcProfileListSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    listAdminProfiles,
  );

  fastify.patch<{
    Params: { userId: string };
    Body: { status: "APPROVED" | "REJECTED" | "SPAM"; note?: string };
  }>(
    "/profiles/:userId/moderate",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-ugc"],
        summary: "Approve / reject a public profile",
        operationId: "moderateUgcProfile",
        "x-instance-only": "all_orgs",
        description:
          "Moderated by the instance, not a tenant (#957): an operator acting in root, or holding " +
          "the permission with `:all_orgs`. A tenant's moderator gets 403.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["userId"],
          additionalProperties: false,
          properties: { userId: { type: "string" } },
        },
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["APPROVED", "REJECTED", "SPAM"] },
            note: { type: "string", maxLength: 500 },
          },
        },
        response: {
          200: adminUgcProfileSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchProfileModerate,
  );
}
