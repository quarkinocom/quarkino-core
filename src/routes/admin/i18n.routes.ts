import type { FastifyInstance } from "fastify";
import {
  getCoverageReport,
  getTranslatable,
  getTranslatableTypes,
  putTranslatable,
} from "../../controllers/i18n/admin-i18n.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  translatableEntityResponseSchema,
  translatableTypesResponseSchema,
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
import {
  deleteMessage,
  getMessage,
  getMessages,
  putMessage,
} from "../../controllers/i18n/admin-messages.controller.js";
import {
  listMessagesQuerySchema,
  listMessagesResponseSchema,
  messageParamsSchema,
  messageResponseSchema,
  setMessageOverrideBodySchema,
} from "../../models/i18n/messages.schemas.js";
import type { ListMessagesQuery } from "../../services/i18n/message-admin.service.js";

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

  fastify.get(
    "/translatable",
    {
      schema: {
        tags: [tag],
        summary: "The kinds of record the caller may translate, and into which languages",
        operationId: "listTranslatableTypes",
        "x-stability": "experimental",
        description:
          "Every kind the translation surface opens for this operator, with its fields. A kind " +
          "left out is one they lack the capability for (403 on every other operation here) or " +
          "one of a module that is off (404). `locales` is the languages that are on, for whoever may " +
          "translate one of them or a system message (`messages:manage`). Any operator may ask: " +
          "with no such capability both are empty.",
        security: sec,
        response: { 200: translatableTypesResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getTranslatableTypes,
  );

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
        description:
          "A type every organisation shares (content types and fields, vocabularies and terms, spec " +
          "forms, form questions) is the instance's to translate: an operator who does not speak " +
          "for it is 403 `translation.rows_are_the_instances`.",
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
        "x-instance-only": "all_orgs",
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
        "x-instance-only": "all_orgs",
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
        "x-instance-only": "all_orgs",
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

  // The catalogue's sentences, overridden (D-012 C): `messages:manage`, the
  // instance only.
  const messages = fastify.requireCapability("messages:manage");
  const messagesTag = "admin-messages";

  fastify.get<{ Querystring: ListMessagesQuery }>(
    "/messages",
    {
      onRequest: messages,
      schema: {
        tags: [messagesTag],
        summary: "Browse the system's messages in one language, with their overrides",
        operationId: "listMessages",
        "x-instance-only": "all_orgs",
        description:
          "Every key of the `en` baseline, and every override of the language whose key is gone, " +
          "by key: the `en` base, the base in the language, the override and what a reader is " +
          "answered now, with a state. `summary` counts the instance's overrides in every " +
          "language and how many are outdated, orphaned or invalid.",
        security: sec,
        querystring: listMessagesQuerySchema,
        response: {
          200: listMessagesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    getMessages,
  );

  fastify.get<{ Params: { locale: string; key: string } }>(
    "/messages/:locale/:key",
    {
      onRequest: messages,
      schema: {
        tags: [messagesTag],
        summary: "One message in one language",
        operationId: "getMessage",
        "x-instance-only": "all_orgs",
        description:
          "The message as the list shows it. 404 when neither the catalogue nor an override has " +
          "the key.",
        security: sec,
        params: messageParamsSchema,
        response: {
          200: messageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    getMessage,
  );

  fastify.put<{ Params: { locale: string; key: string }; Body: { message: string } }>(
    "/messages/:locale/:key",
    {
      onRequest: messages,
      schema: {
        tags: [messagesTag],
        summary: "Set or replace the override of one message in one language",
        operationId: "replaceMessageOverride",
        "x-instance-only": "all_orgs",
        description:
          "Idempotent: the same text again changes nothing. The key must be in the `en` baseline " +
          "and the language known (enabled or not). The text is trimmed, at most 1,000 " +
          "characters, carries exactly the `en` base's placeholders, and no markup unless the " +
          "base has it. At most 5,000 overrides per instance. Every process answers with it " +
          "within two seconds; this one at once.",
        security: sec,
        params: messageParamsSchema,
        body: setMessageOverrideBodySchema,
        response: {
          200: messageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    putMessage,
  );

  fastify.delete<{ Params: { locale: string; key: string } }>(
    "/messages/:locale/:key",
    {
      onRequest: messages,
      schema: {
        tags: [messagesTag],
        summary: "Remove the override of one message, bringing the base back",
        operationId: "deleteMessageOverride",
        "x-instance-only": "all_orgs",
        description:
          "404 when the message has no override in the language. The removed text stays in the " +
          "history, from which `/admin/history` can put it back.",
        security: sec,
        params: messageParamsSchema,
        response: {
          200: messageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteMessage,
  );
}
