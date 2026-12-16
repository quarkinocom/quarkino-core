import type { FastifyRequest } from "fastify";
import type { WebSocket } from "@fastify/websocket";
import { subjectFor, subjectStillStands } from "../realtime/authorize.js";
import { START } from "../realtime/keys.js";
import { seatOf } from "../realtime/limits.js";
import { readHead } from "../realtime/log.js";
import { getRealtimeSettings } from "../realtime/settings.js";
import { createWsTransport } from "../realtime/ws.js";
import { INBOX_STREAM, inboxTopic } from "./inbox-kind.js";

/**
 * The inbox's old live route (M22 T22.5), reduced to an adapter over the
 * real-time layer (M81 T81.5). The kind, and what is said on it, is
 * `inbox-kind.ts`.
 */

// Where callers found it before the kind had its own file.
export { publishUserNotification } from "./inbox-kind.js";

/**
 * `GET /me/notifications/stream`, the route this file used to serve by itself.
 *
 * @deprecated since 2.0.0, for one minor release: subscribe to
 * `kernel.inbox:<your id>` on `/realtime/ws` or `/realtime/sse`, which resumes
 * from a cursor. Until then this is an adapter over that topic and sends what
 * it always sent: one JSON text frame per notification, the row with no
 * envelope, from the moment of connecting and nothing from before it. A `read`
 * event, and everything the layer says about a connection, is not a frame an
 * old client knows, and is not sent.
 */
export async function serveInboxSocket(socket: WebSocket, request: FastifyRequest): Promise<void> {
  const userId = request.user.userId;
  const hub = request.server.realtimeHub;
  const topic = inboxTopic(userId);
  const subject = await subjectFor(userId, request.user.sid ?? null);
  // The place `requireHub` took for this socket (T81.4): the old route is a
  // connection like any other, and counts among the person's.
  const seat = seatOf(request);
  if (!topic || subject.userId === null) {
    if (seat) hub.seats.release(seat);
    socket.close();
    return;
  }
  const settings = await getRealtimeSettings();
  // Live only, as it was: from the log's head, not from the start of what is kept.
  const head = await readHead(topic).catch(() => null);
  await hub.open({
    transport: createWsTransport(socket, (frame) => {
      if (frame.type !== "event" || frame.name !== "notification") return null;
      const { read: _read, ...row } = frame.data as Record<string, unknown>;
      return JSON.stringify(row);
    }),
    topics: [
      {
        topic,
        kind: INBOX_STREAM,
        cursor: head && head.epoch !== "" ? { epoch: head.epoch, offset: head.head } : START,
      },
    ],
    denied: [],
    ...(seat ? { seat } : {}),
    // The old route never ended a connection for its age, and an old client
    // does not know `rt.reauth`. It ends when the account or the session does.
    expiresAt: null,
    heartbeatMs: settings.heartbeatMs,
    recheckMs: settings.recheckMs,
    revalidate: async () => ({ alive: await subjectStillStands(subject), denied: [] }),
  });
}
