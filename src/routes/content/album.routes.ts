import type { FastifyInstance } from "fastify";
import { downloadAlbumItem, requestAlbumLead } from "../../controllers/content/album.controller.js";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";

const leadParamsSchema = {
  type: "object",
  required: ["typeKey", "slug", "fieldKey"],
  properties: {
    typeKey: { type: "string", minLength: 1 },
    slug: { type: "string", minLength: 1 },
    fieldKey: { type: "string", minLength: 1 },
  },
} as const;

const leadBodySchema = {
  type: "object",
  required: ["email", "consent"],
  properties: {
    email: { type: "string", format: "email" },
    name: { type: "string", maxLength: 200 },
    consent: { type: "boolean", const: true },
    itemIndex: { type: "integer", minimum: 0 },
    formData: { type: "object", additionalProperties: true },
  },
} as const;

const leadResponseSchema = {
  type: "object",
  properties: { ok: { type: "boolean" } },
} as const;

const downloadParamsSchema = {
  type: "object",
  required: ["typeKey", "slug", "fieldKey", "index"],
  properties: {
    typeKey: { type: "string", minLength: 1 },
    slug: { type: "string", minLength: 1 },
    fieldKey: { type: "string", minLength: 1 },
    index: { type: "string", pattern: "^\\d+$" },
  },
} as const;

const downloadQuerySchema = {
  type: "object",
  properties: {
    locale: { type: "string", minLength: 2, maxLength: 10 },
    token: {
      type: "string",
      description: "Single-use grant token for a `lead`-gated album (M18).",
    },
  },
} as const;

/**
 * Gated album downloads (M18). One entry-scoped endpoint enforces the album's
 * access level (public / members / lead) and streams the file forced-attachment.
 * `authenticateOptional` links a logged-in customer; `members` albums require it.
 */
export default function albumRoutes(fastify: FastifyInstance) {
  fastify.get<{
    Params: { typeKey: string; slug: string; fieldKey: string; index: string };
    Querystring: { locale?: string; token?: string };
  }>(
    "/:typeKey/:slug/albums/:fieldKey/:index/download",
    {
      onRequest: fastify.authenticateOptional,
      // Downloads are streamed with their own headers; a modest rate limit deters scraping.
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        tags: ["content"],
        summary: "Download an album item (access-gated: public | members | lead)",
        operationId: "downloadAlbumItem",
        params: downloadParamsSchema,
        querystring: downloadQuerySchema,
        response: {
          200: fileResponse(ANY_MEDIA, "The item's bytes, as an attachment under its own type."),
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          410: errorRef,
          429: errorRef,
        },
      },
    },
    downloadAlbumItem,
  );

  fastify.post<{
    Params: { typeKey: string; slug: string; fieldKey: string };
    Body: {
      email: string;
      name?: string;
      consent?: boolean;
      itemIndex?: number;
      formData?: Record<string, unknown>;
    };
  }>(
    "/:typeKey/:slug/albums/:fieldKey/lead",
    {
      // A member may ask for a members-only entry's file (F-054); a guest asks
      // as before, and is refused that entry like its page refuses them.
      onRequest: fastify.authenticateOptional,
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
      schema: {
        tags: ["content"],
        summary: "Submit a lead-gated album's form to receive a one-time download link (M18)",
        operationId: "submitAlbumLead",
        params: leadParamsSchema,
        body: leadBodySchema,
        response: { 200: leadResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    requestAlbumLead,
  );
}
