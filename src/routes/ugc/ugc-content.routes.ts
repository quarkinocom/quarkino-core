import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import { publicEntryQuerySchema } from "../../models/content/content-public.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  createCommentBodySchema,
  createReviewBodySchema,
  ownUgcPostSchema,
  powChallengeSchema,
  publicCommentListSchema,
  publicReviewListSchema,
  ugcAttachmentSchema,
} from "../../models/ugc/ugc.schemas.js";
import { typeSlugParamsSchema } from "../../models/content/content-public.schemas.js";
import {
  getComments,
  getReviews,
  postAttachment,
  postComment,
  postReview,
} from "../../controllers/ugc/ugc.controller.js";
import type { CreateUgcInput } from "../../services/ugc/ugc-post.service.js";
import { requireFeature } from "../../plugins/require-feature.js";

const commentsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    sort: { type: "string", enum: ["newest", "oldest"] },
    ...publicEntryQuerySchema.properties,
  },
} as const;

const reviewsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    sort: { type: "string", enum: ["recent", "top", "helpful"] },
    ...publicEntryQuerySchema.properties,
  },
} as const;

/**
 * The content-nested UGC authoring surface (M24 T24.3), mounted under `/content`.
 * Every route is `authenticateOptional` — a member's identity is auto-filled from
 * the account, a guest supplies the configured matrix fields. Posting rights,
 * required fields, threading, and moderation are all resolved from `config.ugc`.
 */
export default function ugcContentRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateOptional);

  fastify.post<{ Params: { typeKey: string; slug: string }; Body: CreateUgcInput }>(
    "/:typeKey/:slug/comments",
    {
      onRequest: requireFeature("comments"),
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
      schema: {
        tags: ["ugc"],
        summary: "Post a comment on an entry (matrix-validated; threaded via parentId)",
        operationId: "postContentComment",
        params: typeSlugParamsSchema,
        body: createCommentBodySchema,
        response: {
          201: ownUgcPostSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          428: powChallengeSchema, // proof-of-work challenge
          429: errorRef,
        },
      },
    },
    postComment,
  );

  fastify.post<{ Params: { typeKey: string; slug: string }; Body: CreateUgcInput }>(
    "/:typeKey/:slug/reviews",
    {
      onRequest: requireFeature("reviews"),
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
      schema: {
        tags: ["ugc"],
        summary: "Post a review (rating + text) on an entry — one per user",
        operationId: "postContentReview",
        params: typeSlugParamsSchema,
        body: createReviewBodySchema,
        response: {
          201: ownUgcPostSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          428: powChallengeSchema,
          429: errorRef,
        },
      },
    },
    postReview,
  );

  fastify.post<{ Params: { typeKey: string; slug: string } }>(
    "/:typeKey/:slug/ugc-attachment",
    {
      // A limit of its own, as its neighbours have (F-085): a guest could
      // otherwise store files as fast as the connection allowed. Looser than a
      // post's, because one post may carry several.
      config: { rateLimit: { max: 20, timeWindow: "10 minutes" } },
      schema: {
        tags: ["ugc"],
        summary: "Upload a private attachment for a UGC post (multipart)",
        operationId: "uploadUgcAttachment",
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The attachment, stored privately." },
        }),
        params: typeSlugParamsSchema,
        response: {
          201: ugcAttachmentSchema,
          400: errorRef, // magic-byte mismatch
          401: errorRef,
          403: errorRef,
          404: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef, // disallowed MIME / too large
          429: errorRef,
          409: errorRef,
        },
      },
    },
    postAttachment,
  );

  // --- Public reads (T24.5) — approved-only, threaded, aggregated ------------
  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: { page?: number; pageSize?: number; sort?: "newest" | "oldest"; locale?: string };
  }>(
    "/:typeKey/:slug/comments",
    {
      onRequest: requireFeature("comments"),
      schema: {
        tags: ["ugc"],
        summary: "List approved comments on an entry (threaded, paginated)",
        operationId: "listContentComments",
        params: typeSlugParamsSchema,
        querystring: commentsQuerySchema,
        response: {
          200: publicCommentListSchema,
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getComments,
  );

  fastify.get<{
    Params: { typeKey: string; slug: string };
    Querystring: {
      page?: number;
      pageSize?: number;
      sort?: "recent" | "top" | "helpful";
      locale?: string;
    };
  }>(
    "/:typeKey/:slug/reviews",
    {
      onRequest: requireFeature("reviews"),
      schema: {
        tags: ["ugc"],
        summary: "List approved reviews on an entry + the rating aggregate",
        operationId: "listContentReviews",
        params: typeSlugParamsSchema,
        querystring: reviewsQuerySchema,
        response: {
          200: publicReviewListSchema,
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getReviews,
  );
}
