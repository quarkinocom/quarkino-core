import type { FastifyInstance } from "fastify";
import {
  deleteAutomationProvider,
  getAutomationProviders,
  getSuggestionQuality,
  patchAutomationProvider,
  postAutomationProvider,
  verifyAutomationProvider,
} from "../../controllers/automation/automation-provider.controller.js";
import {
  automationProviderCreateBodySchema,
  automationProviderListQuerySchema,
  automationProviderListResponseSchema,
  automationProviderParamsSchema,
  automationProviderResponseSchema,
  automationProviderUpdateBodySchema,
  automationProviderVerifyResponseSchema,
  suggestionQualityResponseSchema,
} from "../../models/automation/automation-provider.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { AutomationProviderInput } from "../../services/automation/provider-config.service.js";

/**
 * Configuring the external model vendors translation, assist and vision call, and
 * reading what their answers cost (#14).
 *
 * Without a row here every assist action and every translation answers
 * `automation.not_configured`, and until these routes existed the only way to add one was the
 * database. Gated on `settings.*`: a vendor's credentials are instance configuration, and the
 * gate is the one the other instance-level configuration surfaces already use. Only an operator
 * acting for the instance is served: the vendors serve every organisation (403
 * `automation.providers_are_the_instances`).
 */
export default function adminAutomationProviderRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("settings.list", "settings.list");
  const can_create = fastify.requirePermission("settings.create", "settings.create");
  const can_edit = fastify.requirePermission("settings.edit", "settings.edit");
  const can_destroy = fastify.requirePermission("settings.destroy", "settings.destroy");

  const tag = "admin-automation";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: { purpose?: string } }>(
    "/providers",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "The configured model vendors (credentials as field names only)",
        operationId: "listAutomationProviders",
        "x-instance-only": "all_orgs",
        description:
          "Beside the rows, `adapters` are what a new row may name: for each purpose, the " +
          "credentials and the settings its form asks for. `usageCurrency` is the currency a " +
          "price is given in.",
        security: sec,
        querystring: automationProviderListQuerySchema,
        response: {
          200: automationProviderListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAutomationProviders,
  );

  fastify.post<{ Body: AutomationProviderInput }>(
    "/providers",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Configure a model vendor for translation, assist or vision",
        operationId: "createAutomationProvider",
        "x-instance-only": "all_orgs",
        description:
          "The adapter must be registered for the purpose, and a row may be enabled only once " +
          "every credential and every required setting its adapter declares is present (`adapters` " +
          "of the list). Credentials are encrypted on write and never returned.",
        security: sec,
        body: automationProviderCreateBodySchema,
        response: {
          201: automationProviderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAutomationProvider,
  );

  fastify.patch<{ Params: { id: string }; Body: AutomationProviderInput }>(
    "/providers/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Change a model vendor's configuration",
        operationId: "updateAutomationProvider",
        "x-instance-only": "all_orgs",
        description:
          "An omitted or empty credential keeps its stored value; `settings` is replaced whole. " +
          "Enabling re-checks that every required credential and setting is present.",
        security: sec,
        params: automationProviderParamsSchema,
        body: automationProviderUpdateBodySchema,
        response: {
          200: automationProviderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchAutomationProvider,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/providers/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Remove a model vendor's configuration",
        operationId: "deleteAutomationProvider",
        "x-instance-only": "all_orgs",
        description:
          "The usage ledger keeps what the vendor cost: its rows hold the provider key as a " +
          "recorded value.",
        security: sec,
        params: automationProviderParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteAutomationProvider,
  );

  fastify.post<{ Params: { id: string } }>(
    "/providers/:id/verify",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Try a model vendor's account with the smallest request of its purpose",
        operationId: "verifyAutomationProvider",
        "x-instance-only": "all_orgs",
        description:
          "Works for a row that is not enabled. One word is translated or written, or one tiny " +
          "picture described, by the row's own adapter and model, and the answer is thrown away. " +
          "The vendor may charge for it: `billed` says so, and it is in the usage ledger and " +
          "counts towards the hourly allowance. Always 200: `blockedBy` when nothing was sent, " +
          "`reason` when the vendor was asked and it did not work. It neither puts the vendor on " +
          "cooldown nor takes it off.",
        security: sec,
        params: automationProviderParamsSchema,
        response: {
          200: automationProviderVerifyResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    verifyAutomationProvider,
  );

  fastify.get(
    "/suggestion-quality",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "What each assist action cost, and how much of it was kept",
        operationId: "getSuggestionQuality",
        "x-instance-only": "all_orgs",
        description:
          "Per action key, from the usage ledger: calls, how many answers were accepted, edited " +
          "or discarded, and how many nobody acted on (counted, never inferred), and the spend, " +
          "in total and per KEPT answer: in `costs` per currency as the ledger has it, and as " +
          "one figure converted into `currencyCode`.",
        security: sec,
        response: { 200: suggestionQualityResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getSuggestionQuality,
  );
}
