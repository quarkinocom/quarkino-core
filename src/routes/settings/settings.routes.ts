import type { FastifyInstance } from "fastify";
import { getSettingsPublic } from "../../controllers/settings/settings.controller.js";
import { publicSettingsMapSchema } from "../../models/settings/setting.schemas.js";

/**
 * Public site settings — the curated `isPublic` subset, grouped, with logos
 * resolved to proxied /media URLs. Read-only, tokenless, long-cached.
 */
export default function settingsRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/",
    {
      schema: {
        tags: ["settings"],
        summary: "Get public site settings (grouped; logos as /media URLs)",
        operationId: "getPublicSettings",
        response: {
          200: {
            type: "object",
            required: ["settings"],
            properties: {
              settings: publicSettingsMapSchema,
            },
          },
        },
      },
    },
    getSettingsPublic,
  );
}
