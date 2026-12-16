import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { WebSocket } from "ws";

/**
 * Reading a stream in a test (M81 T81.3).
 *
 * `app.inject` buffers a whole response, so it cannot tell a stream from a body
 * that arrived at once, and it never returns for a response that stays open.
 * `openSse` listens on an ephemeral port and reads the response with `fetch`,
 * as a client that is not a browser does. Every stream opened here is tracked:
 * call `closeStreams()` in `afterEach`, or `app.close()` waits on them.
 */

export interface SseMessage {
  /** The event's name; `comment` for a `:` line, `retry` for a `retry:` line. */
  readonly event: string;
  readonly id?: string;
  /** The `data` line, parsed as JSON; a comment's text; a retry's milliseconds. */
  readonly data: unknown;
  /** The block as it arrived, for a byte-for-byte comparison. */
  readonly raw: string;
}

export interface SseStream {
  readonly status: number;
  readonly headers: Headers;
  /** For a response that is not a stream: its body. */
  readonly body: () => Promise<string>;
  /** Everything received so far. */
  readonly messages: SseMessage[];
  /** The next message not yet handed out, or a rejection after `timeoutMs`. */
  next(timeoutMs?: number): Promise<SseMessage>;
  /** The next message that is an event of a topic or an `rt.*` one, skipping comments and retries. */
  nextEvent(timeoutMs?: number): Promise<SseMessage>;
  /** Resolves when the server ended the response. */
  ended(timeoutMs?: number): Promise<void>;
  /**
   * For a stream opened `stalled`: start reading now, and resolve with every
   * message once the server ended the response.
   */
  drain(timeoutMs?: number): Promise<SseMessage[]>;
  /** The `id` of the last event of a topic received. */
  lastId(): string | undefined;
  close(): Promise<void>;
}

const listening = new WeakMap<FastifyInstance, Promise<string>>();
const open = new Set<SseStream>();

/** The app's base URL, listening on an ephemeral port from the first call. */
export function baseUrl(app: FastifyInstance): Promise<string> {
  let url = listening.get(app);
  if (!url) {
    url = app.listen({ port: 0, host: "127.0.0.1" }).then(() => {
      const { port } = app.server.address() as AddressInfo;
      return `http://127.0.0.1:${port}`;
    });
    listening.set(app, url);
  }
  return url;
}

function parse(block: string): SseMessage {
  if (block.startsWith(":")) return { event: "comment", data: block.slice(1).trim(), raw: block };
  const fields: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1).replace(/^ /, "");
  }
  if (fields.retry !== undefined && fields.event === undefined) {
    return { event: "retry", data: Number(fields.retry), raw: block };
  }
  return {
    event: fields.event ?? "message",
    ...(fields.id !== undefined ? { id: fields.id } : {}),
    data: fields.data !== undefined ? (JSON.parse(fields.data) as unknown) : undefined,
    raw: block,
  };
}

export interface OpenSseOptions {
  /** Topic names; joined into `?topics=`. */
  readonly topics?: readonly string[];
  readonly headers?: Record<string, string>;
  /** Sent as `Last-Event-ID`. */
  readonly lastEventId?: string;
  /** Sent as `?cursor=`. */
  readonly cursor?: string;
  /** Another path than `/realtime/sse` (a module's route that answers with a stream). */
  readonly path?: string;
  readonly method?: string;
  /** A request body, for a module's `POST` that answers with a stream. */
  readonly body?: string;
  /** When true the stream is never read: a reader that does not drain. */
  readonly stalled?: boolean;
  /**
   * The loopback address the request comes from. Without one, a request that
   * carries no session comes from an address of its own: opening is limited to
   * ten a minute per address for nobody signed in (T81.4), and the guests of a
   * test file are different people, as they would be from different addresses.
   */
  readonly localAddress?: string;
}

let guests = 0;
/** An address in 127.0.0.0/8 no other guest of this process has used. */
function guestAddress(): string {
  guests += 1;
  return `127.${100 + (Math.floor(guests / 62_500) % 100)}.${1 + (Math.floor(guests / 250) % 250)}.${1 + (guests % 250)}`;
}

/** `fetch`, from a chosen local address: what `fetch` itself has no option for. */
function fetchFrom(
  localAddress: string,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const request = httpRequest(
      url,
      { method: init.method, headers: init.headers, localAddress, agent: false },
      (incoming) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        incoming.on("error", () => undefined);
        resolve(
          new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, {
            status: incoming.statusCode ?? 0,
            headers,
          }),
        );
      },
    );
    request.on("error", reject);
    init.signal.addEventListener("abort", () => request.destroy());
    request.end(init.body);
  });
}

export async function openSse(
  app: FastifyInstance,
  options: OpenSseOptions = {},
): Promise<SseStream> {
  const base = await baseUrl(app);
  const query = new URLSearchParams();
  if (options.topics) query.set("topics", options.topics.join(","));
  if (options.cursor !== undefined) query.set("cursor", options.cursor);
  const path = options.path ?? "/realtime/sse";
  const suffix = query.size > 0 ? `${path.includes("?") ? "&" : "?"}${query.toString()}` : "";
  const abort = new AbortController();
  const headers: Record<string, string> = {
    accept: "text/event-stream",
    ...(options.lastEventId !== undefined ? { "last-event-id": options.lastEventId } : {}),
    ...options.headers,
  };
  const signedIn = Object.keys(headers).some((name) =>
    ["cookie", "authorization"].includes(name.toLowerCase()),
  );
  const localAddress = options.localAddress ?? (signedIn ? undefined : guestAddress());
  const init = {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
    signal: abort.signal,
  };
  const url = `${base}${path}${suffix}`;
  const response = localAddress ? await fetchFrom(localAddress, url, init) : await fetch(url, init);

  const messages: SseMessage[] = [];
  let handed = 0;
  let finished = false;
  let waiting: (() => void)[] = [];
  const wake = () => {
    const all = waiting;
    waiting = [];
    for (const resolve of all) resolve();
  };

  const streaming =
    response.status === 200 &&
    (response.headers.get("content-type") ?? "").startsWith("text/event-stream");
  let bodyText: Promise<string> | null = null;

  let started = false;
  const start = () => {
    if (started || !streaming) return;
    started = true;
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (let at = buffer.indexOf("\n\n"); at !== -1; at = buffer.indexOf("\n\n")) {
            messages.push(parse(buffer.slice(0, at)));
            buffer = buffer.slice(at + 2);
          }
          wake();
        }
      } catch {
        // Aborted by `close()`, or the server went away: the stream is over.
      }
      finished = true;
      wake();
    })();
  };
  if (!options.stalled) start();

  const until = async (ready: () => boolean, timeoutMs: number, what: string): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new Error(
          `no ${what} within ${timeoutMs} ms; received: ${JSON.stringify(messages.map((m) => m.event))}`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        waiting.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  const stream: SseStream = {
    status: response.status,
    headers: response.headers,
    body: () => (bodyText ??= response.text()),
    messages,
    async next(timeoutMs = 3_000) {
      await until(() => messages.length > handed || finished, timeoutMs, "message");
      if (messages.length <= handed) throw new Error("the stream ended");
      handed += 1;
      return messages[handed - 1]!;
    },
    async nextEvent(timeoutMs = 3_000) {
      for (;;) {
        const message = await stream.next(timeoutMs);
        if (message.event !== "comment" && message.event !== "retry") return message;
      }
    },
    async ended(timeoutMs = 3_000) {
      await until(() => finished, timeoutMs, "end of the stream");
    },
    async drain(timeoutMs = 10_000) {
      start();
      await until(() => finished, timeoutMs, "end of the stream");
      return messages;
    },
    lastId: () => messages.findLast((message) => message.id !== undefined)?.id,
    async close() {
      open.delete(stream);
      abort.abort();
      await Promise.resolve();
    },
  };
  open.add(stream);
  return stream;
}

/** Close every stream a test left open. */
export async function closeStreams(): Promise<void> {
  await Promise.all([...open].map((stream) => stream.close()));
}

/** The cursor an `id` stands for, decoded: `{ topic: "<epoch>:<offset>" }`. */
export function decodeId(id: string): Record<string, string> {
  return JSON.parse(Buffer.from(id, "base64url").toString("utf8")) as Record<string, string>;
}

// ---------------------------------------------------------------------------
// WebSocket (M81 T81.5)
// ---------------------------------------------------------------------------

export interface WsFrame {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface WsClient {
  readonly socket: WebSocket;
  /** Every frame received so far, parsed. */
  readonly frames: WsFrame[];
  /** How many pings the server has sent, counted from the handshake. */
  pings(): number;
  /** The next frame not yet handed out, or a rejection after `timeoutMs`. */
  next(timeoutMs?: number): Promise<WsFrame>;
  /** The next frame of this `type`, skipping others. */
  nextOf(type: string, timeoutMs?: number): Promise<WsFrame>;
  /** Send a frame: an object as JSON, a string as it is. */
  send(frame: unknown): void;
  /** Resolves when the connection closed, with the code and the reason it closed with. */
  closed(timeoutMs?: number): Promise<{ code: number; reason: string }>;
  close(): Promise<void>;
}

export interface OpenWsOptions {
  /** Another path than `/realtime/ws`. */
  readonly path?: string;
  readonly headers?: Record<string, string>;
  /** Sent as `?ticket=`. */
  readonly ticket?: string;
  /** Other query parameters, as they are. */
  readonly query?: Record<string, string>;
  /** Sent as `Origin`, as a browser would. */
  readonly origin?: string;
  /** False: a peer that never answers a ping. */
  readonly autoPong?: boolean;
}

/** What a handshake was answered: the open connection, or the HTTP refusal. */
export type WsHandshake =
  | { readonly status: 101; readonly client: WsClient }
  | { readonly status: number; readonly client?: undefined; readonly body: string };

const sockets = new Set<WsClient>();

/** Open a WebSocket to a listening app, as a client that is not a browser does. */
export async function handshakeWs(
  app: FastifyInstance,
  options: OpenWsOptions = {},
): Promise<WsHandshake> {
  const base = (await baseUrl(app)).replace(/^http/, "ws");
  const query = new URLSearchParams(options.query);
  if (options.ticket !== undefined) query.set("ticket", options.ticket);
  const path = options.path ?? "/realtime/ws";
  const socket = new WebSocket(`${base}${path}${query.size > 0 ? `?${query.toString()}` : ""}`, {
    headers: { ...options.headers },
    ...(options.origin !== undefined ? { origin: options.origin } : {}),
    ...(options.autoPong === false ? { autoPong: false } : {}),
  });

  const frames: WsFrame[] = [];
  let handed = 0;
  let end: { code: number; reason: string } | null = null;
  let waiting: (() => void)[] = [];
  const wake = () => {
    const all = waiting;
    waiting = [];
    for (const resolve of all) resolve();
  };
  // Counted from the start too: a ping sent while the caller was still
  // awaiting the open is a ping all the same (W10 missed one on the runner).
  let pings = 0;
  socket.on("ping", () => {
    pings += 1;
  });
  // Listening from the start: the first frame may arrive with the handshake.
  socket.on("message", (raw: Buffer) => {
    frames.push(JSON.parse(raw.toString("utf8")) as WsFrame);
    wake();
  });
  socket.on("close", (code: number, reason: Buffer) => {
    end = { code, reason: reason.toString("utf8") };
    wake();
  });

  const until = async (ready: () => boolean, timeoutMs: number, what: string): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new Error(
          `no ${what} within ${timeoutMs} ms; received: ${JSON.stringify(frames.map((f) => f.type))}`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        waiting.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  const refused = await new Promise<{ status: number; body: string } | null>((resolve, reject) => {
    socket.once("open", () => resolve(null));
    socket.once("unexpected-response", (_request, response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    socket.once("error", (error) => {
      // After `unexpected-response` the library also reports an error: the answer is the refusal.
      if (!/Unexpected server response/.test(error.message)) reject(error);
    });
  });
  if (refused) return refused;
  socket.on("error", () => {});

  const client: WsClient = {
    socket,
    frames,
    pings: () => pings,
    async next(timeoutMs = 3_000) {
      await until(() => frames.length > handed || end !== null, timeoutMs, "frame");
      if (frames.length <= handed) throw new Error("the connection closed");
      handed += 1;
      return frames[handed - 1]!;
    },
    async nextOf(type, timeoutMs = 3_000) {
      for (;;) {
        const frame = await client.next(timeoutMs);
        if (frame.type === type) return frame;
      }
    },
    send(frame) {
      socket.send(typeof frame === "string" ? frame : JSON.stringify(frame));
    },
    async closed(timeoutMs = 3_000) {
      await until(() => end !== null, timeoutMs, "close");
      return end!;
    },
    async close() {
      sockets.delete(client);
      if (end === null) {
        socket.terminate();
        await until(() => end !== null, 3_000, "close");
      }
    },
  };
  sockets.add(client);
  return { status: 101, client };
}

/** `handshakeWs`, for a handshake the test expects to be accepted. */
export async function openWs(app: FastifyInstance, options: OpenWsOptions = {}): Promise<WsClient> {
  const answered = await handshakeWs(app, options);
  if (answered.status !== 101 || !answered.client) {
    throw new Error(`the handshake was refused: ${answered.status}`);
  }
  return answered.client;
}

/** Close every socket a test left open. */
export async function closeSockets(): Promise<void> {
  await Promise.all([...sockets].map((client) => client.close()));
}
