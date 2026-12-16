import type { FastifyReply, FastifyRequest } from "fastify";
import { realtimeApi } from "../../services/realtime/api.js";
import { authoriseTopics, subjectOf } from "../../services/realtime/authorize.js";
import { serveProbe } from "../../services/realtime/probe.js";
import { cursorsOf, serveSse } from "../../services/realtime/serve.js";
import { issueTicket } from "../../services/realtime/tickets.js";
import { BadRequestError, ForbiddenError, UnauthorizedError } from "../../utils/app-error.js";

/** GET /realtime/sse: the topics asked for, as one stream (M81 T81.3). */
export async function subscribeSse(
  request: FastifyRequest<{ Querystring: { topics: string; cursor?: string; ticket?: string } }>,
  reply: FastifyReply,
): Promise<void> {
  const topics = request.query.topics
    .split(",")
    .map((topic) => topic.trim())
    .filter((topic) => topic !== "");
  await serveSse(request, reply, topics, {
    cursors: cursorsOf(request, request.query.cursor),
    ...(request.query.ticket !== undefined ? { ticket: request.query.ticket } : {}),
  });
}

/** GET /realtime/topics/:topic/events: the same log, under the same authorisation, by HTTP. */
export async function readTopicEvents(
  request: FastifyRequest<{
    Params: { topic: string };
    Querystring: { after?: string; limit?: number };
  }>,
  reply: FastifyReply,
) {
  const { topic } = request.params;
  const subject = await subjectOf(request);
  const verdicts = await authoriseTopics(subject, [topic]);
  // As on the stream: nobody signed in who may not read it is told to sign in.
  if (verdicts.needsSubject || (verdicts.allowed.length === 0 && subject.userId === null)) {
    throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  }
  // 🔒 Refused and absent are one answer: a 404 would say which ids exist.
  if (verdicts.allowed.length === 0) {
    throw new ForbiddenError({ messageKey: "realtime.no_topic_allowed" });
  }
  // A person's own stream, or one a module let them into: never a shared cache's.
  reply.header("cache-control", "private, no-store");
  return realtimeApi.read(topic, {
    after: request.query.after ?? null,
    ...(request.query.limit !== undefined ? { limit: request.query.limit } : {}),
  });
}

/** POST /realtime/tickets: a credential for one connection (M81 T81.5). */
export async function createTicket(
  request: FastifyRequest<{ Body?: { topics?: string[] } }>,
  reply: FastifyReply,
) {
  // 🔒 A credential: never a cache's to keep.
  reply.header("cache-control", "no-store");
  return issueTicket(request, request.body?.topics);
}

/** GET /realtime/probe: one event, and a response held open, for `quarkino doctor` (M81 T81.4). */
export function probeStream(request: FastifyRequest, reply: FastifyReply): void {
  serveProbe(request, reply);
}

/** GET /realtime/ws without an upgrade: there is nothing here to read by HTTP. */
export function expectUpgrade(): never {
  throw new BadRequestError({ messageKey: "realtime.websocket_expected" });
}
