import type { OutgoingHttpHeaders } from "node:http";
import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  BadRequestError,
  ForbiddenError,
  ServiceUnavailableError,
  UnauthorizedError,
} from "../../utils/app-error.js";
import { appendVary } from "../../utils/vary.js";
import { isFeatureEnabled } from "../features/feature-state.js";
import { REALTIME_FEATURE } from "./api.js";
import { authoriseTopics, subjectStillStands } from "./authorize.js";
import { decodeConnectionCursor } from "./cursor.js";
import { START, type Cursor } from "./keys.js";
import { admitConnection, holderOf } from "./limits.js";
import { connectionEndsAt, getRealtimeSettings, TOPICS_CEILING } from "./settings.js";
import { createSseTransport, DEFAULT_RETRY_MS } from "./sse.js";
import { admissionOf, withinTicket } from "./tickets.js";

/**
 * Answering a request with a stream (M81 T81.3).
 *
 * The response is written to the raw socket, so nothing an `onSend` hook adds
 * reaches it. What the hooks of this application add is added here by hand,
 * from the same functions: the CORS and security headers were set on the reply
 * at `onRequest` and are copied, the language and its `Vary` are computed as
 * `locale.plugin` computes them. **A global `onSend` hook added later does not
 * reach a stream**: it is added here as well, or it is not on this response.
 */

/**
 * The most topics a connection may ever carry. The instance's setting
 * (`realtime_max_topics_per_connection`, T81.4) lowers it and cannot raise it.
 */
export const MAX_TOPICS = TOPICS_CEILING;

/** The cursors a client sent: the header a browser sets by itself, or the query parameter. */
export function cursorsOf(request: FastifyRequest, fromQuery?: string): Map<string, Cursor> {
  const header = request.headers["last-event-id"];
  const sent = (Array.isArray(header) ? header[0] : header) ?? fromQuery;
  if (sent === undefined || sent === "") return new Map();
  const cursors = decodeConnectionCursor(sent);
  if (!cursors) throw new BadRequestError({ messageKey: "realtime.invalid_cursor" });
  return cursors;
}

export interface StreamOptions {
  /** `<epoch>:<offset>` per topic. A topic with none is read from the start of what is kept. */
  readonly cursors?: ReadonlyMap<string, Cursor>;
  /** A ticket presented as `?ticket=` (T81.5): who the connection is, in place of the session. */
  readonly ticket?: string;
}

/**
 * Answer `request` with the stream of `topics`. Throws before any byte is
 * written where nothing may be streamed (401, 403, 400, 429, 503); after that
 * the reply is hijacked and the connection belongs to the hub.
 */
export async function serveSse(
  request: FastifyRequest,
  reply: FastifyReply,
  topics: readonly string[],
  options: StreamOptions = {},
): Promise<void> {
  const settings = await getRealtimeSettings();
  if (topics.length > settings.maxTopics) {
    throw new BadRequestError({
      messageKey: "realtime.too_many_topics",
      params: { max: settings.maxTopics },
    });
  }
  const admission = await admissionOf(request, options.ticket);
  const { subject } = admission;
  // 🔒 A principal's ticket is good on the page it was issued to, and no other.
  const requestOrigin = request.headers.origin ?? null;
  if (admission.origin !== undefined && requestOrigin !== admission.origin) {
    throw new ForbiddenError({ messageKey: "auth.origin_not_allowed" });
  }
  // A ticket issued for a list of topics reads no other: the same answer as a
  // topic that is refused.
  const { asked, outside } = withinTicket(admission, topics);
  const verdicts = await authoriseTopics(subject, asked);
  verdicts.denied.push(...outside);
  // Nobody signed in who may read nothing asked for is told to sign in, whether
  // the topic needs a person, is refused or does not exist: one answer. A topic
  // that needs a person is only one of the refused where others are served (F-327):
  // the stream starts for the ones allowed and the others are told denied.
  if (verdicts.allowed.length === 0 && subject.userId === null && subject.principal === null)
    throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  if (verdicts.allowed.length === 0) {
    throw new ForbiddenError({ messageKey: "realtime.no_topic_allowed" });
  }

  const hub = request.server.realtimeHub;
  try {
    await hub.ensureReady();
  } catch {
    throw new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
  }
  // The last thing that can refuse, and the first that holds something: a
  // place is taken only for a connection that will be opened (T81.4).
  const seat = await admitConnection(request, reply, hub, holderOf(subject), settings);
  if (admission.origin !== undefined && admission.origin !== null) {
    // The page a principal's ticket was issued to may read the stream, though
    // it is not on the instance's list: exactly that origin, and no cookie.
    reply.header("access-control-allow-origin", admission.origin);
    reply.removeHeader("access-control-allow-credentials");
    appendVary(reply, "Origin");
  }

  try {
    reply.header("content-language", await resolveRequestLocale(request));
    appendVary(reply, "Accept-Language");
  } catch {
    // As the hook: stamping a language never breaks a response.
  }
  reply.hijack();
  const raw = reply.raw;
  const set: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value !== undefined) set[name] = value;
  }
  raw.writeHead(200, {
    ...set,
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "x-accel-buffering": "no",
    // Not `keep-alive`: a socket that carried a stream is not handed back for
    // another request. Node then closes it when the response ends, which is
    // what lets `close()` return on a deploy (D-008, T81.1's finding: an ended
    // response on a keep-alive socket held it until the client let go).
    connection: "close",
  });
  raw.write(`retry: ${DEFAULT_RETRY_MS}\n\n`);

  const allowed = verdicts.allowed;
  await hub.open({
    transport: createSseTransport(raw),
    topics: allowed.map(({ topic, kind }) => ({
      topic,
      kind,
      cursor: options.cursors?.get(topic) ?? START,
    })),
    denied: verdicts.denied,
    seat,
    expiresAt: connectionEndsAt(admission.expiresAt, settings),
    heartbeatMs: settings.heartbeatMs,
    recheckMs: settings.recheckMs,
    revalidate: async () => {
      if (!(await subjectStillStands(subject))) return { alive: false, denied: [] };
      const again = await authoriseTopics(
        subject,
        allowed.map(({ topic }) => topic),
      );
      return { alive: true, denied: again.denied };
    },
  });
}

const wantsStream = (request: FastifyRequest): boolean =>
  (request.headers.accept ?? "")
    .split(",")
    .some((part) => part.trim().toLowerCase().startsWith("text/event-stream"));

/**
 * For a module's route that has just made a topic: answer with its stream
 * where the client asked for one (`Accept: text/event-stream`), and say so.
 * False: nothing was written, and the route answers its JSON as it would have.
 */
export async function streamTopic(
  request: FastifyRequest,
  reply: FastifyReply,
  topic: string,
  options: { cursor?: Cursor } = {},
): Promise<boolean> {
  if (!wantsStream(request) || !(await isFeatureEnabled(REALTIME_FEATURE))) return false;
  await serveSse(request, reply, [topic], {
    cursors: options.cursor ? new Map([[topic, options.cursor]]) : cursorsOf(request),
  });
  return true;
}
