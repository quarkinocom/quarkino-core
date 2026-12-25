import type { FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "@fastify/websocket";
import {
  ForbiddenError,
  ServiceUnavailableError,
  UnauthorizedError,
} from "../../utils/app-error.js";
import { authoriseTopics, subjectStillStands } from "./authorize.js";
import type { Frame, Transport } from "./connection.js";
import { decodeConnectionCursor } from "./cursor.js";
import type { Connection, OpenTopic } from "./hub.js";
import { START, type Cursor } from "./keys.js";
import { admitConnection, holderOf, seatOf } from "./limits.js";
import { MAX_TOPICS } from "./serve.js";
import { connectionEndsAt, getRealtimeSettings, type RealtimeSettings } from "./settings.js";
import { admissionOf, withinTicket, type Admission } from "./tickets.js";

/**
 * WebSocket, as a transport of the hub (M81 T81.5, D81.2).
 *
 * The same topics, the same authorisation and the same cursor as Server-Sent
 * Events, framed as JSON; and the one thing a stream of HTTP cannot do, which
 * is change what it reads while it is open. A client speaks here only about
 * its subscriptions (`subscribe`, `unsubscribe`, `ping`). What a person does is
 * still a `POST` with a schema, an idempotency key and a rate limit (D81.2).
 *
 * Who connects is decided before the upgrade, as an HTTP answer: a browser's
 * handshake carries the session cookie whatever page opened it, so its
 * `Origin` is held to the allow-list (RFC 6455 §10.2; the cross-site WebSocket
 * hijack is this check missing), and nobody is upgraded who is nobody.
 */

/** A client→server frame is a subscription, never a document: larger closes the connection (1009). */
export const WS_MAX_FRAME_BYTES = 4 * 1024;
/** A ping every 25 seconds, under the 30 to 60 an idle connection is given by the proxies on the way. */
export const WS_PING_SECONDS = 25;
/** Unanswered pings after which the peer is taken for gone. */
export const WS_MISSED_PINGS = 2;

/** Above this much unsent, the hub queues instead of writing. */
const HIGH_WATER_BYTES = 64 * 1024;
/** How long a peer has to answer a close before the socket is destroyed. */
const CLOSE_GRACE_MS = 1_000;
/** Frames a client may have waiting to be answered: more is not a client. */
const MAX_PENDING_FRAMES = 64;

const OPEN = 1;
const CLOSED = 3;

/**
 * Run `listener` when the socket closes, or at once if it already has. A route
 * awaits between the upgrade and handing the socket on (the inbox's old route
 * reads the subject, the settings and the log's head first), and a client may
 * close in that gap: its `close` event has fired by then, and a listener added
 * after it would wait for ever, holding the hub's connection and its seat.
 */
function whenClosed(socket: WebSocket, listener: () => void): void {
  if (socket.readyState === CLOSED) queueMicrotask(listener);
  else socket.once("close", listener);
}
/** RFC 6455 §7.4.1, and 1012/1013 of the IANA registry. */
const CLOSE = { normal: 1000, policy: 1008, restart: 1012, tryLater: 1013 } as const;

// ---------------------------------------------------------------------------
// Keeping the connections alive, and finding the ones that are not
// ---------------------------------------------------------------------------

interface Kept {
  readonly socket: WebSocket;
  missed: number;
}

/**
 * One timer for every socket of the process, as the library's own guide has
 * it, and not one per socket. A browser answers a ping by itself; a peer that
 * is gone without a close (a phone that left the network) answers nothing, and
 * is found here instead of holding its place until the kernel gives up.
 */
const kept = new Set<Kept>();
let beat: NodeJS.Timeout | null = null;
let pingMs = WS_PING_SECONDS * 1_000;

function onBeat(): void {
  for (const entry of kept) {
    if (entry.missed >= WS_MISSED_PINGS) {
      // Not `close()`: that waits for an answer from a peer that gives none.
      entry.socket.terminate();
      continue;
    }
    entry.missed += 1;
    if (entry.socket.readyState === OPEN) entry.socket.ping();
  }
}

function keep(socket: WebSocket): Kept {
  const entry: Kept = { socket, missed: 0 };
  kept.add(entry);
  const heard = () => {
    entry.missed = 0;
  };
  // Anything heard is life: the answer to a ping, or a frame of the client's own.
  socket.on("pong", heard);
  socket.on("message", heard);
  whenClosed(socket, () => {
    kept.delete(entry);
    if (kept.size === 0 && beat) {
      clearInterval(beat);
      beat = null;
    }
  });
  beat ??= setInterval(onBeat, pingMs).unref();
  return entry;
}

/** Test seam: how often a ping is sent (`null` puts the 25 seconds back). */
export function setWsPingIntervalForTests(ms: number | null): void {
  pingMs = ms ?? WS_PING_SECONDS * 1_000;
  if (beat) clearInterval(beat);
  beat = kept.size > 0 ? setInterval(onBeat, pingMs).unref() : null;
}

// ---------------------------------------------------------------------------
// The transport
// ---------------------------------------------------------------------------

/**
 * A frame as a WebSocket carries it: an event of a topic with the connection's
 * cursor beside it, and what the layer says under its own name as the `type`.
 */
export function wsFrame(frame: Frame): string {
  if (frame.type === "event") {
    return JSON.stringify({
      type: "event",
      name: frame.name,
      topic: frame.topic,
      offset: frame.offset,
      data: frame.data,
      cursor: frame.cursor,
    });
  }
  return JSON.stringify({ ...frame.data, type: frame.name });
}

/**
 * `encode` answers what a frame is on this socket, or null for one it does not
 * carry: the inbox's old route sends its own frames over the same transport.
 */
export function createWsTransport(
  socket: WebSocket,
  encode: (frame: Frame) => string | null = wsFrame,
): Transport {
  let open = true;
  let blocked = false;
  const drains: (() => void)[] = [];
  keep(socket);

  const write = (text: string | null): boolean => {
    if (text === null || !open || socket.readyState !== OPEN) return true;
    socket.send(text, () => {
      if (blocked && socket.bufferedAmount <= HIGH_WATER_BYTES / 2) {
        blocked = false;
        for (const listener of drains) listener();
      }
    });
    if (socket.bufferedAmount > HIGH_WATER_BYTES) blocked = true;
    return !blocked;
  };

  return {
    name: "ws",
    send: (frame) => write(encode(frame)),
    // The ping above is this transport's keep-alive: a proxy counts it as traffic.
    heartbeat: () => true,
    close(options) {
      if (!open) return;
      open = false;
      if (options?.retryMs !== undefined) {
        // What `retry:` is to an event stream: how long to wait before coming back.
        socket.close(CLOSE.restart, `retry:${Math.round(options.retryMs)}`);
      } else {
        socket.close(CLOSE.normal);
      }
      // A close is a question, and a peer that is gone does not answer it. The
      // socket is destroyed all the same, so nothing waits on it (T81.1's
      // finding: `app.close()` waits for every socket).
      const timer = setTimeout(() => socket.terminate(), CLOSE_GRACE_MS);
      timer.unref();
      socket.once("close", () => clearTimeout(timer));
    },
    onDrain(listener) {
      drains.push(listener);
    },
    onClose(listener) {
      whenClosed(socket, () => {
        open = false;
        listener();
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Before the upgrade
// ---------------------------------------------------------------------------

/**
 * `onRequest`, ahead of the session: a browser names the page that opened the
 * connection, and a page that is not ours is refused before anything is
 * upgraded or read. A request with no `Origin` is not a browser's (an app, a
 * server): it has no cookie to borrow, and is accepted on its credentials.
 *
 * 🔒 Not a proof of anything by itself: a client that is not a browser sends
 * whatever `Origin` it likes. It is what stops a browser from lending one
 * site's cookie to another's script, which is the only thing asked of it.
 *
 * A handshake that presents a ticket is not refused here (D-011 K3): a
 * principal's ticket was issued to a page that need not be on the instance's
 * list (a widget on a customer's site), and which page it was is in the
 * ticket, not yet read. Such a request is marked, and `admitWs` decides once
 * the ticket is spent: a person's ticket from a page not on the list is
 * refused exactly as before, a principal's must come from the page it was
 * issued to. A ticket is no cookie: a page that holds one was given it.
 */
export function checkHandshakeOrigin(request: FastifyRequest): Promise<void> {
  const origin = request.headers.origin;
  if (origin !== undefined && !request.server.browserOriginAllowed(origin)) {
    const ticket = (request.query as { ticket?: unknown } | undefined)?.ticket;
    if (typeof ticket !== "string") {
      return Promise.reject(new ForbiddenError({ messageKey: "auth.origin_not_allowed" }));
    }
    unvetted.add(request);
  }
  return Promise.resolve();
}

/** Handshakes from a page not on the list that presented a ticket: decided after it is spent. */
const unvetted = new WeakSet<FastifyRequest>();
const admissions = new WeakMap<FastifyRequest, Admission>();
const settingsAt = new WeakMap<FastifyRequest, RealtimeSettings>();

/**
 * `onRequest`, after the optional session: who this connection is. A ticket if
 * one is presented, else the session; and nobody is not upgraded. A connection
 * has asked for no topic yet, so there is nothing nobody could be let in to
 * read: 401, as on every route that declares a session. (Somebody not signed
 * in reads a public kind over Server-Sent Events.)
 *
 * Read from the raw query, before validation: an anonymous caller is told to
 * sign in, never what was wrong with its request (BUG-AUTH-01).
 */
export async function admitWs(request: FastifyRequest): Promise<void> {
  const ticket = (request.query as { ticket?: unknown } | undefined)?.ticket;
  const admission = await admissionOf(request, typeof ticket === "string" ? ticket : undefined);
  if (admission.origin !== undefined) {
    // 🔒 A principal's ticket opens a connection from the page it was issued
    // to and from no other, on the list or not.
    if ((request.headers.origin ?? null) !== admission.origin) {
      throw new ForbiddenError({ messageKey: "auth.origin_not_allowed" });
    }
  } else if (unvetted.has(request)) {
    throw new ForbiddenError({ messageKey: "auth.origin_not_allowed" });
  }
  if (admission.subject.userId === null && admission.subject.principal === null) {
    throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  }
  admissions.set(request, admission);
}

/**
 * `preHandler`: a connection that could never be woken is not upgraded, and
 * neither is one over a ceiling (T81.4). Both are HTTP answers to the
 * handshake: after the upgrade there is no status to give.
 */
export async function requireHub(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const hub = request.server.realtimeHub;
  try {
    await hub.ensureReady();
  } catch {
    throw new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
  }
  // A request that is not an upgrade is answered 400 by the handler: it opens
  // nothing, so it takes no place.
  if (request.headers.upgrade?.toLowerCase() !== "websocket") return;
  const admission = admissions.get(request);
  const who = admission ? holderOf(admission.subject) : (request.user?.userId ?? null);
  const settings = await getRealtimeSettings();
  settingsAt.set(request, settings);
  await admitConnection(request, reply, hub, who, settings);
}

// ---------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------

type Op =
  | { op: "subscribe"; topics: string[]; cursors: ReadonlyMap<string, Cursor> }
  | { op: "unsubscribe"; topics: string[] }
  | { op: "ping" };

const topicList = (value: unknown): string[] | null =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= MAX_TOPICS &&
  value.every((topic) => typeof topic === "string")
    ? [...new Set(value)]
    : null;

/** What a frame asks for, or the key of why it asks for nothing this layer does. */
export function parseOp(text: string): Op | { error: string } {
  let frame: unknown;
  try {
    frame = JSON.parse(text);
  } catch {
    return { error: "realtime.unknown_op" };
  }
  if (frame === null || typeof frame !== "object" || Array.isArray(frame)) {
    return { error: "realtime.unknown_op" };
  }
  const { op, topics, cursor } = frame as Record<string, unknown>;
  if (op === "ping") return { op };
  if (op !== "subscribe" && op !== "unsubscribe") return { error: "realtime.unknown_op" };
  const list = topicList(topics);
  if (!list) return { error: "realtime.invalid_frame" };
  if (op === "unsubscribe") return { op, topics: list };
  if (cursor === undefined || cursor === null || cursor === "") {
    return { op, topics: list, cursors: new Map() };
  }
  const cursors = typeof cursor === "string" ? decodeConnectionCursor(cursor) : null;
  return cursors ? { op, topics: list, cursors } : { error: "realtime.invalid_cursor" };
}

/**
 * The handler of `GET /realtime/ws`, once upgraded. The connection belongs to
 * the hub from here: it opens with no topic and stays open with none.
 */
export function serveWs(socket: WebSocket, request: FastifyRequest): void {
  const hub = request.server.realtimeHub;
  const admission = admissions.get(request);
  if (!admission) {
    // Not reachable past `admitWs`; and if it ever is, nobody is served.
    socket.close(CLOSE.policy);
    return;
  }
  const { subject } = admission;
  let connection: Connection | null = null;

  const seat = seatOf(request);
  let maxTopics = MAX_TOPICS;
  const opened = (async () => {
    const settings = settingsAt.get(request) ?? (await getRealtimeSettings());
    maxTopics = settings.maxTopics;
    connection = await hub.open({
      transport: createWsTransport(socket),
      topics: [],
      denied: [],
      ...(seat ? { seat } : {}),
      expiresAt: connectionEndsAt(admission.expiresAt, settings),
      heartbeatMs: settings.heartbeatMs,
      recheckMs: settings.recheckMs,
      lingers: true,
      revalidate: async () => {
        if (!(await subjectStillStands(subject))) return { alive: false, denied: [] };
        const again = await authoriseTopics(subject, [...(connection?.subscriptions.keys() ?? [])]);
        return { alive: true, denied: again.denied };
      },
    });
  })();
  opened.catch(() => socket.close(CLOSE.tryLater));
  // A socket that went before the hub had it: its place goes back now.
  socket.once("close", () => {
    if (seat && !connection) hub.seats.release(seat);
  });

  const answer = async (text: string): Promise<void> => {
    const open = connection;
    if (!open || open.closed) return;
    const asked = parseOp(text);
    if ("error" in asked) {
      // Said, and the connection stays: a client newer than this server sends
      // an op it does not know, and loses nothing it was reading.
      open.say("rt.error", { key: asked.error });
      return;
    }
    if (asked.op === "ping") {
      open.say("rt.pong", {});
      return;
    }
    if (asked.op === "unsubscribe") {
      const left = asked.topics.filter((topic) => open.subscriptions.has(topic));
      for (const topic of left) hub.detach(open, topic);
      open.say("rt.unsubscribed", { topics: left });
      return;
    }
    const held: OpenTopic[] = [];
    const fresh: string[] = [];
    for (const topic of asked.topics) {
      const subscription = open.subscriptions.get(topic);
      if (subscription) held.push({ topic, kind: subscription.kind, cursor: subscription.cursor });
      else fresh.push(topic);
    }
    if (open.subscriptions.size + fresh.length > maxTopics) {
      open.say("rt.error", { key: "realtime.too_many_topics", max: maxTopics });
      return;
    }
    // 🔒 A ticket issued for a list of topics reads no other, and a topic is
    // authorised by its kind each time it is asked for: the same two steps as
    // the event stream's, in the same order.
    const within = withinTicket(admission, fresh);
    const verdicts = await authoriseTopics(subject, within.asked);
    await hub.subscribe(
      open,
      [
        ...held,
        ...verdicts.allowed.map(({ topic, kind }) => ({
          topic,
          kind,
          cursor: asked.cursors.get(topic) ?? START,
        })),
      ],
      [...verdicts.denied, ...within.outside],
    );
  };

  // Listening before anything is awaited, and answered one at a time in the
  // order sent: a `subscribe` followed at once by its `unsubscribe` ends
  // unsubscribed.
  let pending = 0;
  let chain: Promise<void> = opened.catch(() => {});
  socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
    if (pending >= MAX_PENDING_FRAMES) {
      socket.close(CLOSE.policy);
      return;
    }
    pending += 1;
    const text = isBinary ? "" : rawText(raw);
    chain = chain
      // A frame arrives outside any request: the composition is the hub's.
      .then(() => hub.inScope(() => answer(text)))
      .catch((error: unknown) => {
        request.log.warn({ err: error }, "real-time: a frame could not be answered");
      })
      .finally(() => {
        pending -= 1;
      });
  });
}

function rawText(raw: Buffer | ArrayBuffer | Buffer[]): string {
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw as ArrayBuffer).toString("utf8");
}
