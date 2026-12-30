import type { FastifyInstance } from "fastify";
import { errorRef, paginationQueryProperties } from "../../models/common.schemas.js";
import { savedArticleListSchema } from "../../models/account/me-dashboard.schemas.js";
import {
  deleteSavedArticle,
  getSavedArticles,
  postSavedArticle,
} from "../../controllers/case/me-dashboard.controller.js";

/**
 * A member's saved articles (M22 T22.5), registered under `/me`.
 *
 * Its own plugin, and ungated (F-447): a bookmark belongs to the engagement
 * module and to no feature of it. It sat in the dashboard group, which the
 * `cases` feature gates, so a magazine without cases had no bookmarks and
 * switching forms off (which `cases` depends on) took them away.
 */
const pageQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    type: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "Only the saved entries of this content type, by its key (`product`). `total` counts them " +
        "alone. A key no type has matches nothing: 200 with an empty list.",
    },
    ...paginationQueryProperties,
  },
} as const;

export default function meSavedArticlesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  // --- Saved articles -------------------------------------------------------
  fastify.get<{ Querystring: { page?: number; pageSize?: number; type?: string } }>(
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
}
