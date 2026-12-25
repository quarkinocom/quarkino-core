import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  featureBulkResponseSchema,
  featureListResponseSchema,
  featureToggleResponseSchema,
} from "../../models/features/feature.schemas.js";
import {
  getAdminFeatures,
  patchAdminFeature,
  putAdminFeatures,
} from "../../controllers/features/admin-feature.controller.js";

/**
 * White-label feature management (M23 T23.3). All routes require
 * `features:manage` (SUPER_ADMIN only). The registry owns the metadata; these
 * endpoints read the catalog with live state and toggle it with dependency
 * integrity enforced in the service.
 */
export default function adminFeatureRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("features.list", "features.list");
  const can_config = instanceWrite(fastify, "features.config", "features.config");

  fastify.get(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-features"],
        summary: "List the feature catalog with live state + dependents",
        operationId: "listFeatures",
        security: [{ cookieAuth: [] }],
        response: {
          200: featureListResponseSchema,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminFeatures,
  );

  fastify.patch<{ Params: { key: string }; Body: { enabled: boolean } }>(
    "/:key",
    {
      onRequest: can_config,
      schema: {
        tags: ["admin-features"],
        summary: "Enable or disable a feature (config-guarded → 409 on violation)",
        operationId: "updateFeature",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          required: ["enabled"],
          properties: { enabled: { type: "boolean" } },
          additionalProperties: false,
        },
        response: {
          200: featureToggleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchAdminFeature,
  );

  // `features.config`, not `features.list` (#952). This is the most powerful
  // operation in the module — it can disable every non-core feature on the
  // instance in one call, and a disabled feature 404s its endpoints and drops
  // its nav items and widgets — and it was naming the READ permission while the
  // single toggle named the write one. `catalog.ts` declares `config` as a real
  // verb on this resource; picking the read verb for a write route is wrong in
  // the vocabulary the file is written in.
  fastify.put<{ Body: { features: Record<string, boolean> } }>(
    "/",
    {
      onRequest: can_config,
      schema: {
        tags: ["admin-features"],
        summary: "Bulk set features (dependency-ordered, per-key partial success)",
        operationId: "setFeatures",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          required: ["features"],
          properties: {
            features: { type: "object", additionalProperties: { type: "boolean" } },
          },
          additionalProperties: false,
        },
        response: {
          200: featureBulkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    putAdminFeatures,
  );
}
