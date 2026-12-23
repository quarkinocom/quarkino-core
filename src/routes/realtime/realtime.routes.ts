import type { FastifyInstance, FastifyRequest } from "fastify";
import { errorRef, fileResponse } from "../../models/common.schemas.js";
import {
  PROBE_DESCRIPTION,
  sseQuerySchema,
  SSE_DESCRIPTION,
  ticketBodySchema,
  ticketResponseSchema,
  topicEventsQuerySchema,
  topicEventsResponseSchema,
  topicParamsSchema,
  wsQuerySchema,
  WS_DESCRIPTION,
} from "../../models/realtime/realtime.schemas.js";
import {
  createTicket,
  expectUpgrade,
  probeStream,
  readTopicEvents,
  subscribeSse,
} from "../../controllers/realtime/realtime.controller.js";
import { keyGeneratorFor } from "../../plugins/rateLimit.plugin.js";
import { admitWs, checkHandshakeOrigin, requireHub, serveWs } from "../../services/realtime/ws.js";

/**
 * The real-time layer's own routes (M81 T81.3, D81.2), mounted at `/realtime`
 * behind the feature of that name.
 *
 * A client receives here and sends nowhere here: what a person does is a
 * `POST` to the module's route, with a schema, an idempotency key and a rate
 * limit, as every other write is.
 */
export default function realtimeRoutes(fastify: FastifyInstance) {
  const tags = ["realtime"];
  // Signed in or not: a public kind is read by anybody. The session is declared
  // all the same, because it is what the rate limit is keyed on (a person, not
  // the address an office shares), and so nobody signed in who may read nothing
  // is answered 401, as on every route that declares one.
  const optional: Record<string, string[]>[] = [{}, { cookieAuth: [] }];

  // Opening is what is limited, not the events that follow: a client that
  // reconnects in a loop is stopped here. Thirty a minute for a person, counted
  // by the person; ten for nobody signed in, counted by the address (T81.4):
  // a guest has no account to be counted by, and no ceiling of connections of
  // their own, so the door is narrower. A request that presents a ticket is a
  // person or is refused (401), so it is held to a person's number at the
  // address it comes from.
  const opener = keyGeneratorFor("actor");
  const OPENING = { person: 30, guest: 10 };
  const openingLimit = {
    max: (request: FastifyRequest) => {
      const ticket = (request.query as { ticket?: unknown } | undefined)?.ticket;
      return opener(request).startsWith("actor:") || typeof ticket === "string"
        ? OPENING.person
        : OPENING.guest;
    },
    timeWindow: "1 minute",
    keyGenerator: opener,
  };

  fastify.get<{ Querystring: { topics: string; cursor?: string; ticket?: string } }>(
    "/sse",
    {
      onRequest: fastify.authenticateOptional,
      config: { rateLimit: openingLimit },
      schema: {
        tags,
        summary: "Subscribe to one or more topics over Server-Sent Events",
        operationId: "subscribeRealtimeSse",
        "x-stability": "experimental",
        description:
          "One connection carries up to sixteen topics. Each is authorised by its kind; a topic " +
          "that may not be read and one that does not exist are both answered `rt.denied`, and " +
          "the others are served. With none allowed no stream starts: 403, or 401 to nobody signed in. A " +
          "browser resumes by itself (`Last-Event-ID`); another client sends `cursor`. The " +
          "connection ends when the session's access token does, and after " +
          "`realtime_max_connection_minutes` at the latest (`rt.reauth` both times). A client " +
          "that can set no header presents a `ticket` in place of the session. A ticket a module " +
          "issued for somebody without an account (a principal) reads only its own topics, from " +
          "the page it was issued to; the stream then answers CORS for that page. A person holds " +
          "at most `realtime_max_connections_per_user` connections at once, over both " +
          "transports and every API process: one more is 429 `realtime.too_many_connections`. " +
          "A process that is full answers 503. Both carry `Retry-After`. Opening is limited to " +
          "thirty a minute for a person and ten a minute per address for nobody signed in.",
        security: optional,
        querystring: sseQuerySchema,
        // The stream's type is on its own response, never an operation-level
        // `produces`: that would put every error under it too (#532).
        response: {
          200: fileResponse("text/event-stream", SSE_DESCRIPTION),
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
    },
    subscribeSse,
  );

  fastify.get<{ Params: { topic: string }; Querystring: { after?: string; limit?: number } }>(
    "/topics/:topic/events",
    {
      onRequest: fastify.authenticateOptional,
      schema: {
        tags,
        summary: "Read a topic's events from a cursor, without a stream",
        operationId: "readRealtimeTopic",
        "x-stability": "experimental",
        description:
          "The log by HTTP: for a client that polls, and for what a stream cannot serve. The " +
          "same authorisation as the stream; a topic that may not be read and one that does not " +
          "exist are the same 403 (401 to nobody signed in).",
        security: optional,
        params: topicParamsSchema,
        querystring: topicEventsQuerySchema,
        response: {
          200: topicEventsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          503: errorRef,
        },
      },
    },
    readTopicEvents,
  );

  fastify.route<{ Querystring: { ticket?: string } }>({
    method: "GET",
    url: "/ws",
    // In this order: a page that is not ours is refused whoever it says it is;
    // then who is asking, by the session or by a ticket, and nobody is 401.
    onRequest: [checkHandshakeOrigin, fastify.authenticateOptional, admitWs],
    preHandler: requireHub,
    // As the event stream: opening is what is limited.
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      tags,
      summary: "Subscribe to topics over a WebSocket, and change them while connected",
      operationId: "subscribeRealtimeWs",
      "x-stability": "experimental",
      description:
        "The same topics, authorisation and cursor as the event stream, with subscriptions that " +
        "change during the connection. Signed in by the session cookie, by `Authorization`, or by " +
        "a `ticket` (the only credential read from the query: a browser's `WebSocket` can set no " +
        "header). A browser's `Origin` must be an allowed one; a principal's ticket, which a module " +
        "issued for somebody without an account, is accepted from the page it was issued to and " +
        "from no other. The connection opens with no topic; " +
        "a ping is sent every 25 seconds and a peer that misses two is closed. The limits of the " +
        "event stream hold here: 429 `realtime.too_many_connections` for a person's connection " +
        "past `realtime_max_connections_per_user`, 503 from a process that is full, each with " +
        "`Retry-After` and each an answer to the handshake.",
      security: [{ cookieAuth: [] }],
      querystring: wsQuerySchema,
      response: {
        101: { type: "null", description: WS_DESCRIPTION },
        400: errorRef,
        401: errorRef,
        403: errorRef,
        404: errorRef,
        429: errorRef,
        503: errorRef,
      },
    },
    handler: expectUpgrade,
    wsHandler: serveWs,
  });

  fastify.get(
    "/probe",
    {
      // Ten a minute per address: it is asked by a doctor, not by a page.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags,
        summary: "A three-second stream that tells whether a proxy buffers",
        operationId: "probeRealtimeStream",
        "x-stability": "experimental",
        description:
          "For whoever runs the instance: `quarkino doctor` reads this through the public " +
          "address. One event is written at once and the response is then held open for three " +
          "seconds. A reader that has the event within two seconds is behind nothing that " +
          "buffers; one that has it only when the response ends is. It reads no topic, needs " +
          "no session, and is not counted among anybody's connections.",
        response: {
          200: fileResponse("text/event-stream", PROBE_DESCRIPTION),
          404: errorRef,
          429: errorRef,
        },
      },
    },
    probeStream,
  );

  fastify.post<{ Body?: { topics?: string[] } }>(
    "/tickets",
    {
      onRequest: fastify.authenticate,
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        tags,
        summary: "Issue a single-use ticket that opens one real-time connection",
        operationId: "createRealtimeTicket",
        "x-stability": "experimental",
        description:
          "For a client that can set no header on the connection (a browser's `WebSocket`, or " +
          "`EventSource` with a token session). The ticket stands for this session, is good for " +
          "sixty seconds and for the first connection that presents it, and may be limited to a " +
          "list of topics. An access token is never put in a URL.",
        security: [{ cookieAuth: [] }],
        body: ticketBodySchema,
        response: {
          200: ticketResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
    },
    createTicket,
  );
}
