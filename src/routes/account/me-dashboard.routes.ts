import type { FastifyInstance } from "fastify";
import { errorRef, paginationQueryProperties } from "../../models/common.schemas.js";
import {
  meDashboardSchema,
  notificationFeedSchema,
  notificationsReadResultSchema,
  profileCompletionSchema,
  savedArticleListSchema,
} from "../../models/account/me-dashboard.schemas.js";
import {
  deleteSavedArticle,
  getDashboard,
  getNotifications,
  getProfileCompletionHandler,
  getSavedArticles,
  postNotificationsRead,
  postSavedArticle,
} from "../../controllers/case/me-dashboard.controller.js";
import { serveInboxSocket } from "../../services/notifications/inbox-stream.js";
import { checkHandshakeOrigin, requireHub } from "../../services/realtime/ws.js";

/**
 * The signed-in customer's dashboard surface (M22 T22.5): the in-app
 * notification feed (REST + a live WebSocket stream), saved articles, profile
 * completion, and a one-call `/dashboard` composite. Registered under `/me`.
 */
const pageQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

export default function meDashboardRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  // --- Notifications: REST feed + mark-read --------------------------------
  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/notifications",
    {
      schema: {
        tags: ["cases"],
        summary: "List my in-app notifications (+ unread count)",
        operationId: "listMyNotifications",
        security: [{ cookieAuth: [] }],
        // 🔴 Both reads took `page` and `pageSize` and declared NO querystring
        // at all, so the values arrived unvalidated as strings and worked only
        // by coercion (#530). Declared now, alongside the page metadata the
        // responses were also missing.
        querystring: pageQuerySchema,
        response: { 200: notificationFeedSchema, 400: errorRef, 401: errorRef },
      },
    },
    getNotifications,
  );

  fastify.post<{ Body: { ids?: string[] } }>(
    "/notifications/read",
    {
      schema: {
        tags: ["cases"],
        summary: "Mark some (or all) notifications read",
        operationId: "markMyNotificationsRead",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          properties: { ids: { type: "array", items: { type: "string" } } },
          additionalProperties: false,
        },
        response: {
          200: notificationsReadResultSchema,
          400: errorRef,
          401: errorRef,
        },
      },
    },
    postNotificationsRead,
  );

  // --- Notifications: the old live stream ------------------------------------
  // Deprecated since 2.0.0 (M81 T81.5), kept for one minor release: an adapter
  // over the topic `kernel.inbox:<id>`, which `/realtime/ws` and
  // `/realtime/sse` serve with a cursor. See `serveInboxSocket`, and the
  // upgrade note `inbox-on-the-real-time-layer.md`.
  fastify.get(
    "/notifications/stream",
    {
      websocket: true,
      // A browser sends the session cookie whatever page opened the socket.
      onRequest: [checkHandshakeOrigin, fastify.authenticate],
      // Counted among the person's connections, and against the process's
      // (M81 T81.4): one past a ceiling is refused before the upgrade, as an
      // HTTP answer to the handshake.
      preHandler: requireHub,
      schema: { hide: true },
    },
    serveInboxSocket,
  );

  // --- Saved articles -------------------------------------------------------
  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/saved-articles",
    {
      schema: {
        tags: ["cases"],
        summary: "List my saved articles",
        operationId: "listMySavedArticles",
        security: [{ cookieAuth: [] }],
        querystring: pageQuerySchema,
        response: { 200: savedArticleListSchema, 400: errorRef, 401: errorRef },
      },
    },
    getSavedArticles,
  );

  fastify.post<{ Body: { entryId: string } }>(
    "/saved-articles",
    {
      schema: {
        tags: ["cases"],
        summary: "Save an article (idempotent)",
        operationId: "saveMyArticle",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          required: ["entryId"],
          properties: { entryId: { type: "string" } },
          additionalProperties: false,
        },
        response: { 204: { type: "null" }, 400: errorRef, 401: errorRef },
      },
    },
    postSavedArticle,
  );

  fastify.delete<{ Params: { entryId: string } }>(
    "/saved-articles/:entryId",
    {
      schema: {
        tags: ["cases"],
        summary: "Remove a saved article",
        operationId: "deleteMySavedArticle",
        security: [{ cookieAuth: [] }],
        response: { 204: { type: "null" }, 401: errorRef },
      },
    },
    deleteSavedArticle,
  );

  // --- Profile completion + dashboard composite ----------------------------
  fastify.get(
    "/profile-completion",
    {
      schema: {
        tags: ["cases"],
        summary: "My profile-completion percentage",
        operationId: "getMyProfileCompletion",
        security: [{ cookieAuth: [] }],
        response: { 200: profileCompletionSchema, 401: errorRef },
      },
    },
    getProfileCompletionHandler,
  );

  fastify.get(
    "/dashboard",
    {
      schema: {
        tags: ["cases"],
        summary:
          "One-call dashboard bootstrap (latest case, feed, saved, completion, announcements, FAQ)",
        operationId: "getMyDashboard",
        security: [{ cookieAuth: [] }],
        response: { 200: meDashboardSchema, 401: errorRef },
      },
    },
    getDashboard,
  );
}
