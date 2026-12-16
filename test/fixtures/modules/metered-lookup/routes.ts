import type { FastifyInstance } from "fastify";
import { errorRef } from "../../../../src/models/common.schemas.js";
import type { CursorRequest } from "../../../../src/utils/cursor.js";
import { LOOKUPS_CAPABILITY } from "./back-office.js";
import { fileResponse } from "../../../../src/models/common.schemas.js";
import { streamTopic } from "../../../../src/modules/kernel/public/realtime.js";
import {
  getMyLookup,
  listAllLookups,
  listMyLookups,
  runLookup,
  startStreamedLookup,
  stopMyLookup,
} from "./lookup.service.js";
import {
  allLookupsResponseSchema,
  lookupListQuerySchema,
  lookupParamsSchema,
  lookupResponseSchema,
  streamedLookupResponseSchema,
  myLookupsResponseSchema,
  priceResponseSchema,
  runLookupBodySchema,
} from "./schemas.js";
import { readLookupPricing } from "./settings.js";

/**
 * The module's three route groups: one anybody may read, one a signed-in
 * person uses, one for the panel.
 *
 * A route plugin is an ordinary Fastify plugin. Each route says what it is
 * (`tags`, `summary`, `operationId`) and every status it can answer; the
 * OpenAPI document and the typed client are generated from exactly this.
 */

/** Public: registered at the root, under the prefix the module declares. */
export function lookupPublicRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/price",
    {
      schema: {
        tags: ["metered-lookup"],
        summary: "What one lookup costs",
        operationId: "getLookupPrice",
        response: { 200: priceResponseSchema },
      },
    },
    async () => {
      const { priceMinor, currencyCode } = await readLookupPricing();
      return { priceMinor, currencyCode };
    },
  );
}

/** A person's own: under `/me`, behind `fastify.authenticate`. */
export function lookupMeRoutes(fastify: FastifyInstance) {
  const secured = [{ cookieAuth: [] }];

  fastify.post<{ Body: { query: string } }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["metered-lookup"],
        summary: "Make a lookup, and pay for it from the wallet",
        operationId: "runMyLookup",
        description:
          "The price is held, the provider is asked, and the money is taken only if it answered. " +
          "Too little in the wallet → 409 `wallet.insufficient_funds`; no wallet in the currency " +
          "→ 404 `wallet.no_wallet`; a provider that failed or took too long → 503, and nothing was charged.",
        security: secured,
        body: runLookupBodySchema,
        response: {
          201: lookupResponseSchema,
          400: errorRef,
          401: errorRef,
          409: errorRef,
          404: errorRef,
          503: errorRef,
        },
      },
    },
    async (request, reply) => {
      // `request.user.userId` is the session's. A body never names whose it is.
      const lookup = await runLookup(request.user.userId, request.body.query);
      return reply.code(201).send({ lookup });
    },
  );

  // An answer that arrives in pieces (step 10b). The request writes the row,
  // sets the price aside and enqueues a job; the job produces the answer.
  fastify.post<{ Body: { query: string } }>(
    "/streamed",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["metered-lookup"],
        summary: "Start a lookup whose answer arrives in pieces",
        operationId: "startMyStreamedLookup",
        description:
          "Answers 202 with the lookup and the topic its answer is published on. Sent with " +
          "`Accept: text/event-stream`, the answer is the stream itself. The most the answer " +
          "can cost is held now; what it did cost is taken when it ends, and nothing if it " +
          "failed. One answer at a time for a person: a second while the first is being " +
          "produced → 409 `metered_lookup.already_answering`. Too many starts in a minute → " +
          "429 `metered_lookup.too_many`, with `Retry-After`.",
        security: secured,
        body: runLookupBodySchema,
        produces: ["application/json", "text/event-stream"],
        response: {
          200: fileResponse("text/event-stream", "The answer's stream (docs/realtime.md)."),
          202: streamedLookupResponseSchema,
          400: errorRef,
          401: errorRef,
          409: errorRef,
          404: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
    },
    async (request, reply) => {
      const started = await startStreamedLookup(request.user.userId, request.body.query);
      // The stream where the client asked for one; the JSON otherwise, and
      // while the real-time layer is switched off.
      if (await streamTopic(request, reply, started.stream.topic)) return reply;
      return reply.code(202).send(started);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["metered-lookup"],
        summary: "One of the person's lookups",
        operationId: "getMyLookup",
        description:
          "The source of truth for a streamed answer: what a client reads when it is told " +
          "`rt.reset`, and when it arrives after the stream has gone.",
        security: secured,
        params: lookupParamsSchema,
        response: { 200: lookupResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    async (request) => ({ lookup: await getMyLookup(request.user.userId, request.params.id) }),
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/stop",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["metered-lookup"],
        summary: "Ask a streamed lookup to stop",
        operationId: "stopMyLookup",
        description:
          "A request to the job that is producing the answer. It stops between two pieces, " +
          "takes the cost of what it produced, and ends the stream with `stopped`.",
        security: secured,
        params: lookupParamsSchema,
        response: { 202: lookupResponseSchema, 401: errorRef, 404: errorRef, 409: errorRef },
      },
    },
    async (request, reply) =>
      reply.code(202).send({ lookup: await stopMyLookup(request.user.userId, request.params.id) }),
  );

  fastify.get<{ Querystring: CursorRequest }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["metered-lookup"],
        summary: "The person's lookups, newest first, by cursor",
        operationId: "listMyLookups",
        security: secured,
        querystring: lookupListQuerySchema,
        response: { 200: myLookupsResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    async (request) => listMyLookups(request.user.userId, request.query),
  );
}

/**
 * The panel's: registered inside `/admin`, so the prefix is relative to it.
 * The hook makes every route of the plugin an operator's; the guard on each
 * route says which operator.
 */
export function lookupAdminRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: CursorRequest }>(
    "/",
    {
      onRequest: fastify.requireCapability(LOOKUPS_CAPABILITY.key, "GET /admin/lookups"),
      schema: {
        tags: ["metered-lookup"],
        summary: "Every lookup, newest first, by cursor",
        operationId: "listLookups",
        security: [{ cookieAuth: [] }],
        querystring: lookupListQuerySchema,
        response: { 200: allLookupsResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    async (request) => listAllLookups(request.query),
  );
}
