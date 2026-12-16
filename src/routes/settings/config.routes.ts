import type { FastifyInstance } from "fastify";
import { getConfig } from "../../controllers/settings/config.controller.js";
import { publicConfigResponseSchema } from "../../models/settings/setting.schemas.js";

/**
 * Public instance config (M23 T23.5) — the storefront's boot call: enabled
 * public features + branding theme + curated public settings. Tokenless + cached.
 */
export default function configRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/",
    {
      schema: {
        tags: ["config"],
        summary: "Public white-label config: enabled features + branding theme + settings",
        operationId: "getPublicConfig",
        response: { 200: publicConfigResponseSchema, 304: { type: "null" } },
      },
    },
    getConfig,
  );
}
