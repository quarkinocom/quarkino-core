import type { FastifyInstance } from "fastify";
import {
  getAssistActions,
  postAssistAccept,
  postAssistDiscard,
  postAssistRun,
} from "../../controllers/assist/assist.controller.js";
import {
  assistAcceptBodySchema,
  assistAcceptResponseSchema,
  assistActionsResponseSchema,
  assistDiscardBodySchema,
  assistDiscardResponseSchema,
  assistRunBodySchema,
  assistSuggestionResponseSchema,
} from "../../models/assist/assist.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The back-office assist actions (M45 T45.3).
 *
 * Three endpoints, and the SET is the design: list what exists, run one by key,
 * accept what it said. There is deliberately no fourth that accepts prompt
 * text — the counter-design to Quark's `Modules/AiAssistant`, whose whole
 * surface is a free-form chat thread with unbounded surface, cost and output.
 * `test/unit/assist-registry.test.ts` enumerates these routes and fails on one
 * that takes a prompt, including one added "temporarily" during development,
 * which is how a closed set stops being closed.
 *
 * Every action is capability-gated by its own declaration, and the per-action
 * capability is checked here rather than a single blanket one: proposing alt
 * text is a media right and drafting a description is an editorial one.
 */
export default function adminAssistRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  /*
   * 🔴 #1001 — there is deliberately NO blanket write gate here.
   *
   * `content.*.edit` used to sit on `onRequest` for the run and accept routes,
   * in front of the per-action capability check in the controller — so the two
   * MEDIA actions were unreachable by media operators, who hold `media:manage`
   * and no editorial right. The comment above this block already claimed the
   * per-action check was the gate; the route said otherwise, and the route won.
   *
   * Both handlers resolve the action, 404 an unknown key, and refuse a
   * capability the action declares. That check is the gate, it is per action,
   * and removing the blanket one is what lets it be reached. The catalogue
   * filters by the same per-action capability.
   *
   * The discard route was the remainder (#1105): it takes a ledger row rather
   * than an action key, so it kept the blanket hook until its handler learned
   * to resolve the row to the action that produced it and ask that action's
   * capability. No assist route carries a blanket permission hook now.
   */

  fastify.get(
    "/actions",
    {
      schema: {
        tags: ["admin-assist"],
        "x-stability": "experimental",
        summary: "The assist actions this operator may run",
        operationId: "listAssistActions",
        description:
          "A closed set declared in code. The reviewed PROMPTS are never served — a prompt is the " +
          "action's behaviour, and one an operator could read is one they would ask to edit.",
        security: [{ cookieAuth: [] }],
        response: { 200: assistActionsResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getAssistActions,
  );

  fastify.post<{ Params: { action: string }; Body: { entryId: string } }>(
    "/actions/:action/run",
    {
      schema: {
        tags: ["admin-assist"],
        "x-stability": "experimental",
        summary: "Run one assist action against one entry and get a suggestion",
        operationId: "runAssistAction",
        description:
          "Returns a SUGGESTION and writes nothing. The response names the fields that were sent " +
          "and the ones that were left out, so the egress boundary is visible rather than taken " +
          "on trust. The body accepts an entry id and nothing else: there is no prompt parameter, " +
          "and a body carrying one is refused rather than ignored.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["action"],
          properties: { action: { type: "string", maxLength: 64 } },
        },
        body: assistRunBodySchema,
        response: {
          200: assistSuggestionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
          502: errorRef,
        },
      },
    },
    postAssistRun,
  );

  fastify.post<{ Params: { action: string }; Body: { entryId: string; value: string } }>(
    "/actions/:action/accept",
    {
      schema: {
        tags: ["admin-assist"],
        "x-stability": "experimental",
        summary: "Accept a suggestion — an ordinary validated write, marked machine-assisted",
        operationId: "acceptAssistAction",
        description:
          "The value is the EDITOR's: they may edit it before accepting. It is written through the " +
          "same validated path a typed value takes, so a model's output fails validation exactly " +
          "as a person's would, and the field is marked machine-assisted. Nothing here is public: a " +
          "published entry goes back to a draft with the answer in it (`unpublished: true`), and a " +
          "person publishes it.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["action"],
          properties: { action: { type: "string", maxLength: 64 } },
        },
        body: assistAcceptBodySchema,
        response: {
          200: assistAcceptResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postAssistAccept,
  );

  fastify.post<{ Body: { usageId: string } }>(
    "/suggestions/discard",
    {
      /*
       * No blanket gate (#1105). The handler resolves `usageId` among the
       * caller's own ledger rows to the action that produced it, and refuses
       * a capability that action declares — so the body is validated before
       * the gate runs, because the gate needs the row the body names.
       */
      schema: {
        tags: ["admin-assist"],
        "x-stability": "experimental",
        summary: "Record that a suggestion was discarded — a verdict, not a write",
        operationId: "discardAssistSuggestion",
        description:
          'The operator\'s explicit "no" (M61 T61.4), recorded on the ledger row that paid for ' +
          "the answer, so cost per kept suggestion stays derivable. Silence records nothing: an " +
          "unacted suggestion is reported as unknown, never inferred. Last verdict wins. Gated by " +
          "the capability of the action that produced the answer, as run and accept are: a row " +
          "that is not the caller's own answers 404, and one whose action they may not run, 403.",
        security: [{ cookieAuth: [] }],
        body: assistDiscardBodySchema,
        response: {
          200: assistDiscardResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postAssistDiscard,
  );
}
