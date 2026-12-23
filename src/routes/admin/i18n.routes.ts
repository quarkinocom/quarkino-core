import type { FastifyInstance } from "fastify";
import {
  getCoverageReport,
  getTranslatable,
  putTranslatable,
} from "../../controllers/i18n/admin-i18n.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  translatableEntityResponseSchema,
  translationCoverageResponseSchema,
} from "../../models/i18n/admin-translate.schemas.js";
import {
  getLocaleImpact,
  getLocales,
  putLocales,
} from "../../controllers/i18n/admin-locales.controller.js";
import {
  localeImpactQuerySchema,
  localeImpactResponseSchema,
  localesResponseSchema,
  updateLocalesBodySchema,
} from "../../models/i18n/locales.schemas.js";

interface EntityParams {
  entityType: string;
  id: string;
}
interface WriteBody {
  locale: string;
  values: Record<string, string | Record<string, string>>;
}
interface CoverageQuery {
  entityType: string;
  locale: string;
  limit?: number;
}

/**
 * The unified admin translation surface (M28 T28.9): ONE read/write for any
 * translatable model + a coverage report. `authenticateAdmin` runs here; the
 * per-`entityType` capability is enforced inside each handler (default-deny),
 * because the required capability depends on the path's entityType at runtime.
 */
export default function adminI18nRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-i18n";
  const sec = [{ cookieAuth: [] }];
  const entityParamsSchema = {
    type: "object",
    required: ["entityType", "id"],
    properties: {
      entityType: { type: "string", minLength: 1 },
      id: { type: "string", minLength: 1 },
    },
  } as const;

  fastify.get<{ Params: EntityParams }>(
    "/translatable/:entityType/:id",
    {
      schema: {
        tags: [tag],
        summary: "Read a record's translatable fields (source + per-locale values)",
        operationId: "getTranslatableFields",
        security: sec,
        params: entityParamsSchema,
        response: {
          200: translatableEntityResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getTranslatable,
  );

  fastify.put<{ Params: EntityParams; Body: WriteBody }>(
    "/translatable/:entityType/:id",
    {
      schema: {
        tags: [tag],
        summary: "Upsert a record's translations for a locale (atomic, multi-field)",
        operationId: "saveTranslations",
        security: sec,
        params: entityParamsSchema,
        body: {
          type: "object",
          required: ["locale", "values"],
          additionalProperties: false,
          properties: {
            locale: { type: "string", minLength: 2, maxLength: 10 },
            values: { type: "object", additionalProperties: true },
          },
        },
        response: {
          200: translatableEntityResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putTranslatable,
  );

  fastify.get<{ Querystring: CoverageQuery }>(
    "/coverage",
    {
      schema: {
        tags: [tag],
        summary: "Translation coverage for an entityType + locale",
        operationId: "getTranslationCoverage",
        security: sec,
        querystring: {
          type: "object",
          required: ["entityType", "locale"],
          additionalProperties: false,
          properties: {
            entityType: { type: "string", minLength: 1 },
            locale: { type: "string", minLength: 2, maxLength: 10 },
            limit: { type: "integer", minimum: 1, maximum: 1000 },
          },
        },
        response: {
          200: translationCoverageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    getCoverageReport,
  );

  // The instance's languages (D-012 D): developer tier, the instance only.
  const locales = fastify.requireCapability("locales:manage");
  const localesTag = "admin-locales";

  fastify.get(
    "/locales",
    {
      onRequest: locales,
      schema: {
        tags: [localesTag],
        summary: "The languages this instance knows, which are enabled, and the default",
        operationId: "listLocales",
        description:
          "Every language the build knows (the kernel's, each enabled module's and the operator's " +
          "directory's), with its direction, where it comes from, whether it is enabled or the " +
          "default, and how much of the system's messages it translates.",
        security: sec,
        response: { 200: localesResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getLocales,
  );

  fastify.put<{ Body: { enabled: string[]; default: string } }>(
    "/locales",
    {
      onRequest: locales,
      schema: {
        tags: [localesTag],
        summary: "Replace the enabled languages and the default together",
        operationId: "replaceLocales",
        description:
          "Both settings change in one transaction, or neither does. The default must be one of " +
          "the enabled languages. Disabling a language deletes nothing: its content, its people's " +
          "stored preferences and its translations stay, and come back when it is enabled again.",
        security: sec,
        body: updateLocalesBodySchema,
        response: {
          200: localesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    putLocales,
  );

  fastify.get<{ Querystring: { default: string } }>(
    "/locales/impact",
    {
      onRequest: locales,
      schema: {
        tags: [localesTag],
        summary: "What making a language the default would leave without a fallback",
        operationId: "getLocaleDefaultImpact",
        description:
          "Per type translated as whole rows, how many translation groups have no record in the " +
          "language. A content read falls back to the default's record, so those would have none. " +
          "Advisory: the write does not refuse on it.",
        security: sec,
        querystring: localeImpactQuerySchema,
        response: {
          200: localeImpactResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    getLocaleImpact,
  );
}
