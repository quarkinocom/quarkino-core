import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { logger } from "../../lib/logger.js";
import { createRedisConnection } from "../../lib/queue/connection.js";
import {
  ConnectionQueue,
  type EventFrame,
  type QueueLimits,
  type Subscription,
  type Transport,
} from "./connection.js";
import { encodeConnectionCursor } from "./cursor.js";
import { isLiveKind, type AnyStreamKind } from "./define.js";
import {
  LIVE_PREFIX,
  START,
  WAKE_PREFIX,
  WAKE_STOP,
  liveChannel,
  wakeChannel,
  type Cursor,
} from "./keys.js";
import { ConnectionSeats, type Seat } from "./limits.js";
import { readHead, readLog, realtimeRedis, type LoggedEvent } from "./log.js";
import { noteRealtime, reportHub, type HubSnapshot } from "./stats.js";

/**
 * The hub of one API process (M81 T81.3, D81.1): every local connection, and
 * the two Redis connections they share.
 *
 * The inbox stream opened a Redis connection per socket. Here a process holds
 * two whatever the number of clients: one that sends commands (the layer's own,
 * `realtimeRedis`) and one that is subscribed. A publish wakes the topic's
 * channel and carries no data; the hub then reads the log once and hands the
 * events to every local reader of the topic. Because a wake carries nothing, a
 * lost one is repaired by the next, and by a sweep over the topics somebody
 * here reads.
 *
 * A reader is never handed an event twice or made to miss one: each
 * subscription holds its own cursor, takes only what follows it, and takes it
 * in one place at a time. That is what makes "the backlog, then what is live"
 * safe without a lock: an event that arrives while the backlog is being read is
 * simply after the cursor the backlog leaves.
 *
 * A live kind's topic (#181 B4) has no log: its channel carries the event, the
 * hub hands it to the topic's local readers as it arrives, with offset 0, and
 * a reader's cursor never names the topic. Nothing of it is read, swept or
 * replayed.
 */

/** How many of a topic's latest events the hub keeps to hand to readers that are level. */
const RING = 256;
const READ_BATCH = 500;
const SWEEP_MS = 5_000;
const TICK_MS = 1_000;
/** How long the subscriber connection may take to come up before the hub is called unavailable. */
const READY_TIMEOUT_MS = 2_000;

export const DEFAULT_QUEUE_LIMITS: QueueLimits = Object.freeze({
  maxEvents: 1_000,
  maxBytes: 256 * 1024,
});

interface TopicState {
  readonly topic: string;
  readonly subscriptions: Set<{ connection: Connection; subscription: Subscription }>;
  /** A live kind's topic: its channel carries the events, and there is no log to read. */
  readonly live: boolean;
  /** Null until the log was first looked at. */
  epoch: string | null;
  events: LoggedEvent[];
  last: number;
  closed: boolean;
  pumping: boolean;
  again: boolean;
}

export interface OpenTopic {
  readonly topic: string;
  readonly kind: AnyStreamKind;
  readonly cursor: Cursor;
}

export interface Revalidation {
  /** False: the account or the session is no longer one that may be connected. */
  readonly alive: boolean;
  /** Topics the subject may no longer read. */
  readonly denied: readonly string[];
}

export interface OpenOptions {
  readonly transport: Transport;
  readonly topics: readonly OpenTopic[];
  /** Topics asked for and refused: told to the client, in the order asked. */
  readonly denied: readonly string[];
  /** When the session's access token runs out, in epoch milliseconds. */
  readonly expiresAt: number | null;
  readonly heartbeatMs: number;
  readonly recheckMs: number;
  readonly limits?: QueueLimits;
  /**
   * Stay open with no topic (T81.5): a WebSocket subscribes when it likes, so
   * one that reads nothing yet, or whose last topic ended, is not finished.
   */
  readonly lingers?: boolean;
  /**
   * The place this connection was let in for (T81.4, `admitConnection`). Held
   * until the connection closes. Absent: nothing was counted, which is for a
   * caller inside the process and never for a route.
   */
  readonly seat?: Seat;
  /** Asked every `recheckMs`: is the subject still who it was, and allowed what it reads. */
  revalidate?(): Promise<Revalidation>;
}

export class Connection {
  /** The seat's id where there is one: what the person's count holds for it. */
  readonly id: string;
  readonly subscriptions = new Map<string, Subscription>();
  /** Where the reader is in every topic it asked for, the ended ones included. */
  readonly cursors = new Map<string, Cursor>();
  readonly queue: ConnectionQueue;
  lastWriteAt = Date.now();
  nextRecheckAt: number;
  closed = false;
  rechecking = false;

  constructor(
    readonly options: OpenOptions,
    onOverflow: (kind: AnyStreamKind) => void,
  ) {
    this.id = options.seat?.id ?? randomUUID();
    this.queue = new ConnectionQueue(
      options.transport,
      options.limits ?? DEFAULT_QUEUE_LIMITS,
      onOverflow,
      () => {
        this.lastWriteAt = Date.now();
      },
    );
    this.nextRecheckAt = Date.now() + options.recheckMs;
  }

  say(name: string, data: Record<string, unknown>): void {
    this.queue.push({ type: "rt", name, data }, null);
  }
}

/** What the hub holds now: the operator's view of one process (T81.4). */
export type HubStats = HubSnapshot;

/** Said to every connection of a process that is stopping (T81.4). */
export const SHUTDOWN_RETRY_MS = { min: 1_000, max: 5_000 } as const;

/**
 * How long a client told `rt.shutdown` waits before it comes back: somewhere
 * between one and five seconds, drawn per connection. Told one number, every
 * client of a stopped process would arrive at the next one in the same
 * instant; spread, they arrive over four seconds (the jitter of AWS's
 * "Exponential Backoff And Jitter", applied to the first retry).
 */
export function shutdownRetryMs(random: () => number = Math.random): number {
  const { min, max } = SHUTDOWN_RETRY_MS;
  return Math.round(min + random() * (max - min));
}

export interface HubHooks {
  /** Test seam: awaited before a subscription's own read of the log. */
  beforeBacklogRead?(topic: string): Promise<void>;
}

export class RealtimeHub {
  private readonly connections = new Set<Connection>();
  private readonly topics = new Map<string, TopicState>();
  private subscriber: Redis | null = null;
  private ready: Promise<void> | null = null;
  private tick: NodeJS.Timeout | null = null;
  private lastSweepAt = Date.now();
  private stopped = false;
  /** The most one reader's queue has held, kept past the reader's own end. */
  private queueHighWaterBytes = 0;
  private unreport: (() => Promise<void>) | null = null;
  /** The places connections were let in for, and the person's count (T81.4). */
  readonly seats = new ConnectionSeats();
  /** What else this process holds open and must end when it stops (the probe). */
  private readonly stoppers = new Set<() => void>();
  /**
   * Where the hub's own work runs: the context it was made in, at boot, and
   * never the request that happened to be its first client.
   */
  private readonly outside = new AsyncResource("RealtimeHub");
  hooks: HubHooks = {};
  /** The queue limits of a connection opened from here on; null is the default. */
  limits: QueueLimits | null = null;

  /** `scope` runs a piece of work where the composition can be read (a module's `authorize`). */
  constructor(private readonly scope: <T>(work: () => T) => T = (work) => work()) {}

  /** The Redis connections this hub's clients share: the subscriber, and the layer's own. */
  redisConnections(): number {
    return (this.subscriber ? 1 : 0) + (realtimeRedis() ? 1 : 0);
  }

  stats(): HubStats {
    let queuedEvents = 0;
    let queuedBytes = 0;
    let highWater = this.queueHighWaterBytes;
    const byTransport = { sse: 0, ws: 0 };
    const byKind: Record<string, number> = {};
    for (const connection of this.connections) {
      queuedEvents += connection.queue.queuedEvents;
      queuedBytes += connection.queue.queuedBytes;
      highWater = Math.max(highWater, connection.queue.peakBytes);
      byTransport[connection.options.transport.name] += 1;
      for (const { kind } of connection.subscriptions.values()) {
        byKind[kind.key] = (byKind[kind.key] ?? 0) + 1;
      }
    }
    return {
      connections: this.connections.size,
      byTransport,
      byKind,
      topics: this.topics.size,
      queuedEvents,
      queuedBytes,
      queueHighWaterBytes: highWater,
      redisConnections: this.redisConnections(),
    };
  }

  /**
   * Have `end` called when the hub stops: for a response that is open and is
   * not a connection of the hub. Returns how to take it back.
   */
  onStop(end: () => void): () => void {
    this.stoppers.add(end);
    return () => {
      this.stoppers.delete(end);
    };
  }

  /** Every open connection, for the limits and the shutdown (T81.4). */
  openConnections(): readonly Connection[] {
    return [...this.connections];
  }

  /**
   * Bring the subscriber connection up. Rejects where Redis cannot be reached
   * in time: a stream that could never be woken is not started.
   */
  async ensureReady(): Promise<void> {
    if (this.stopped) throw new Error("the hub is stopped");
    if (!this.ready) {
      this.outside.runInAsyncScope(() => this.connect());
    }
    await this.ready;
  }

  private connect(): void {
    const subscriber = createRedisConnection();
    subscriber.on("error", () => {});
    subscriber.on("message", (channel: string, message: string) => {
      if (channel.startsWith(LIVE_PREFIX)) {
        const state = this.topics.get(channel.slice(LIVE_PREFIX.length));
        if (state?.live) this.sayLive(state, message);
        return;
      }
      if (message === WAKE_STOP || !channel.startsWith(WAKE_PREFIX)) return;
      const state = this.topics.get(channel.slice(WAKE_PREFIX.length));
      if (state) void this.pump(state);
    });
    // A subscription made before a reconnection is restored by ioredis
    // (`autoResubscribe`); what was published in between is found by the sweep.
    this.subscriber = subscriber;
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out")), READY_TIMEOUT_MS);
      const up = () => {
        clearTimeout(timer);
        resolve();
      };
      if (subscriber.status === "ready") up();
      else subscriber.once("ready", up);
    });
    this.ready.catch(() => {
      // Tried again by the next connection.
      this.ready = null;
      this.subscriber = null;
      subscriber.disconnect();
    });
    this.tick ??= setInterval(() => this.onTick(), TICK_MS).unref();
    this.unreport ??= reportHub(() => this.stats());
  }

  async open(options: OpenOptions): Promise<Connection> {
    try {
      await this.ensureReady();
    } catch (error) {
      if (options.seat) this.seats.release(options.seat);
      throw error;
    }
    if (options.seat) this.seats.opened(options.seat);
    const connection = new Connection(
      { ...options, limits: options.limits ?? this.limits ?? DEFAULT_QUEUE_LIMITS },
      (kind) => this.lagging(connection, kind),
    );
    this.connections.add(connection);
    options.transport.onClose(() => this.drop(connection));
    await this.subscribe(connection, options.topics, options.denied);
    return connection;
  }

  /**
   * Tell a connection which topics it is served and which it is refused, then
   * serve them: what a connection opens with, and a WebSocket's `subscribe`
   * (T81.5). A topic the connection already reads is left where it is.
   */
  async subscribe(
    connection: Connection,
    topics: readonly OpenTopic[],
    denied: readonly string[],
  ): Promise<void> {
    if (connection.closed) return;
    // A live topic has no backlog to cover the moment between being told and
    // being listened to: its channel is listened to first, and nothing said on
    // it is handed on until the reader was told it reads it.
    const quiet: Subscription[] = [];
    for (const opened of topics) {
      if (!isLiveKind(opened.kind) || connection.subscriptions.has(opened.topic)) continue;
      const subscription = await this.attach(connection, opened, { quiet: true });
      if (subscription) quiet.push(subscription);
    }
    const heads = await Promise.all(
      topics.map(async ({ topic, kind, cursor }) => {
        // A live topic has no log, and never ends.
        if (isLiveKind(kind)) return { topic, closed: false };
        const head = await readHead(topic).catch(() => null);
        const level = head && cursor.epoch === head.epoch && cursor.offset >= head.head;
        return { topic, closed: Boolean(head?.closed && level) };
      }),
    );
    connection.say("rt.subscribed", {
      topics: topics.map(({ topic, kind, cursor }, index) => ({
        topic,
        cursor: isLiveKind(kind) ? ":0" : `${cursor.epoch}:${cursor.offset}`,
        closed: heads[index]!.closed,
      })),
    });
    for (const topic of denied) connection.say("rt.denied", { topic });
    for (const subscription of quiet) {
      if (connection.subscriptions.get(subscription.topic) === subscription) {
        subscription.attached = true;
      }
    }

    for (const { topic, kind, cursor } of topics) {
      if (connection.subscriptions.has(topic)) continue;
      if (!isLiveKind(kind)) connection.cursors.set(topic, cursor);
      await this.attach(connection, { topic, kind, cursor });
    }
  }

  /** Run a piece of work where the composition can be read: a frame arrives outside any request. */
  inScope<T>(work: () => T): T {
    return this.scope(work);
  }

  /**
   * Add a topic to a connection that is open (a WebSocket's `subscribe`).
   * `quiet`: held, and handed nothing, until the caller lets it go.
   */
  async attach(
    connection: Connection,
    opened: OpenTopic,
    options: { quiet?: boolean } = {},
  ): Promise<Subscription | null> {
    if (connection.closed || connection.subscriptions.has(opened.topic)) return null;
    const live = isLiveKind(opened.kind);
    const subscription: Subscription = {
      topic: opened.topic,
      kind: opened.kind,
      // A cursor a client sent for a live topic names nothing.
      cursor: live ? START : opened.cursor,
      running: false,
      again: false,
      attached: !options.quiet,
    };
    connection.subscriptions.set(opened.topic, subscription);
    if (!live) connection.cursors.set(opened.topic, opened.cursor);

    let state = this.topics.get(opened.topic);
    if (!state) {
      state = {
        topic: opened.topic,
        subscriptions: new Set(),
        live,
        epoch: null,
        events: [],
        last: 0,
        closed: false,
        pumping: false,
        again: false,
      };
      this.topics.set(opened.topic, state);
      state.subscriptions.add({ connection, subscription });
      // Subscribed BEFORE the log is read: whatever is published from here on
      // wakes this hub, and the read below covers everything before. A live
      // topic's channel is all there is: what was said before was said to others.
      await this.subscriber!.subscribe(
        live ? liveChannel(opened.topic) : wakeChannel(opened.topic),
      );
    } else {
      state.subscriptions.add({ connection, subscription });
    }
    if (live) return subscription;
    void this.pump(state);
    void this.advance(state, connection, subscription);
    return subscription;
  }

  /** Take a topic off a connection. */
  detach(connection: Connection, topic: string): void {
    const subscription = connection.subscriptions.get(topic);
    if (!subscription) return;
    subscription.attached = false;
    connection.subscriptions.delete(topic);
    const state = this.topics.get(topic);
    if (!state) return;
    for (const entry of state.subscriptions) {
      if (entry.subscription === subscription) state.subscriptions.delete(entry);
    }
    if (state.subscriptions.size === 0) {
      this.topics.delete(topic);
      const channel = state.live ? liveChannel(topic) : wakeChannel(topic);
      void this.subscriber?.unsubscribe(channel).catch(() => {});
    }
  }

  /** End a connection, having said why. */
  close(
    connection: Connection,
    reason?: { name: string; retryMs?: number; final?: boolean },
  ): void {
    if (connection.closed) return;
    if (reason) {
      // Said past the queue: what is waiting is what the reader could not take.
      connection.queue.clear();
      connection.options.transport.send({
        type: "rt",
        name: reason.name,
        // Said in the frame as well as by the transport's own means (`retry:`,
        // a close reason): a client that parses frames reads it where it is.
        data: reason.retryMs !== undefined ? { retryMs: reason.retryMs } : {},
      });
    }
    connection.options.transport.close({
      ...(reason?.retryMs !== undefined ? { retryMs: reason.retryMs } : {}),
      ...(reason?.final ? { final: true } : {}),
    });
    this.drop(connection);
  }

  /** End a connection once everything waiting for it has been written. */
  private finish(connection: Connection): void {
    connection.queue.whenEmpty(() => this.close(connection));
  }

  /** A connection whose last topic went: finished, unless it may ask for another. */
  private emptied(connection: Connection): void {
    if (connection.subscriptions.size === 0 && !connection.options.lingers) this.finish(connection);
  }

  private drop(connection: Connection): void {
    if (connection.closed) return;
    connection.closed = true;
    for (const topic of [...connection.subscriptions.keys()]) this.detach(connection, topic);
    this.queueHighWaterBytes = Math.max(this.queueHighWaterBytes, connection.queue.peakBytes);
    connection.queue.clear();
    this.connections.delete(connection);
    if (connection.options.seat) this.seats.release(connection.options.seat);
  }

  private lagging(connection: Connection, kind: AnyStreamKind): void {
    logger.warn({ kind: kind.key }, "real-time: a reader fell behind and was disconnected");
    noteRealtime("laggingDisconnects");
    this.close(connection, { name: "rt.lagging" });
  }

  /**
   * A live event, as its channel carried it: handed to every local reader of
   * the topic now, and kept by nobody. The connection's cursor is the one it
   * had: a live event moves no reader anywhere.
   */
  private sayLive(state: TopicState, message: string): void {
    let event: { n?: unknown; d?: unknown };
    try {
      event = JSON.parse(message) as { n?: unknown; d?: unknown };
    } catch {
      return;
    }
    if (event === null || typeof event !== "object" || typeof event.n !== "string") return;
    for (const { connection, subscription } of state.subscriptions) {
      if (!subscription.attached || connection.closed) continue;
      const frame: EventFrame = {
        type: "event",
        topic: state.topic,
        name: event.n,
        offset: 0,
        data: event.d,
        cursor: encodeConnectionCursor(connection.cursors),
      };
      connection.queue.push(frame, subscription.kind);
    }
  }

  /** Read what the topic's log has past what the hub holds, and hand it on. */
  private async pump(state: TopicState): Promise<void> {
    if (state.live) return;
    if (state.pumping) {
      state.again = true;
      return;
    }
    state.pumping = true;
    try {
      do {
        state.again = false;
        if (state.epoch === null) {
          // The first look: the hub starts level with the log. What is older
          // is read by each subscription for itself, from its own cursor.
          const head = await readHead(state.topic);
          state.epoch = head.epoch;
          state.last = head.head;
          state.closed = head.closed;
        } else {
          for (;;) {
            const log = await readLog(
              state.topic,
              { epoch: state.epoch, offset: state.last },
              READ_BATCH,
            );
            state.events = log.reset ? log.events : [...state.events, ...log.events];
            if (state.events.length > RING) state.events = state.events.slice(-RING);
            state.epoch = log.cursor.epoch;
            state.last = log.cursor.offset;
            state.closed = log.closed && state.last >= log.head;
            if (log.events.length < READ_BATCH) break;
          }
        }
        for (const { connection, subscription } of state.subscriptions) {
          void this.advance(state, connection, subscription);
        }
      } while (state.again && state.subscriptions.size > 0);
    } catch {
      // The store did not answer. Nothing was handed on; the sweep asks again.
    } finally {
      state.pumping = false;
    }
  }

  /** Hand one subscription everything after its cursor: from the hub's ring, or from the log. */
  private async advance(
    state: TopicState,
    connection: Connection,
    subscription: Subscription,
  ): Promise<void> {
    if (subscription.running) {
      subscription.again = true;
      return;
    }
    subscription.running = true;
    try {
      do {
        subscription.again = false;
        let ended = false;
        if (this.level(state, subscription.cursor)) {
          for (const event of state.events) {
            if (!subscription.attached) break;
            if (event.offset > subscription.cursor.offset) {
              this.deliver(connection, subscription, state.epoch!, event);
            }
          }
          ended = state.closed && subscription.cursor.offset >= state.last;
        } else {
          await this.hooks.beforeBacklogRead?.(state.topic);
          for (;;) {
            const log = await readLog(state.topic, subscription.cursor, READ_BATCH);
            if (!subscription.attached) break;
            if (log.reset) {
              // What the reader held cannot be continued: it reloads what it
              // shows from the API, and goes on from what follows.
              connection.say("rt.reset", { topic: state.topic });
            }
            for (const event of log.events) {
              this.deliver(connection, subscription, log.cursor.epoch, event);
            }
            subscription.cursor = log.cursor;
            connection.cursors.set(state.topic, log.cursor);
            ended = log.closed && log.cursor.offset >= log.head;
            if (log.events.length < READ_BATCH) break;
          }
          // The hub may hold more by now, or less: either way, look again.
          if (!ended && state.epoch !== null && !this.level(state, subscription.cursor)) {
            void this.pump(state);
          } else if (!ended && state.last > subscription.cursor.offset) {
            subscription.again = true;
          }
        }
        if (ended && subscription.attached) {
          connection.say("rt.closed", { topic: state.topic });
          this.detach(connection, state.topic);
          this.emptied(connection);
        }
      } while (subscription.again && subscription.attached && !connection.closed);
    } catch {
      // The store did not answer; the sweep brings the subscription back here.
    } finally {
      subscription.running = false;
    }
  }

  /** Whether everything a subscription lacks is in what the hub holds of the topic. */
  private level(state: TopicState, cursor: Cursor): boolean {
    if (state.epoch === null) return false;
    const first = state.events[0];
    if (cursor.epoch === "" && cursor.offset === 0) {
      // Nothing read yet: level with a log that has nothing, or whose first event is held.
      return first ? first.offset === 1 : state.last === 0;
    }
    if (cursor.epoch !== state.epoch) return false;
    return first ? cursor.offset >= first.offset - 1 : cursor.offset >= state.last;
  }

  private deliver(
    connection: Connection,
    subscription: Subscription,
    epoch: string,
    event: LoggedEvent,
  ): void {
    subscription.cursor = { epoch, offset: event.offset };
    connection.cursors.set(subscription.topic, subscription.cursor);
    const frame: EventFrame = {
      type: "event",
      topic: subscription.topic,
      name: event.name,
      offset: event.offset,
      data: event.data,
      cursor: encodeConnectionCursor(connection.cursors),
    };
    connection.queue.push(frame, subscription.kind);
  }

  private onTick(): void {
    const now = Date.now();
    this.seats.tick();
    if (now - this.lastSweepAt >= SWEEP_MS) {
      this.lastSweepAt = now;
      for (const state of this.topics.values()) if (!state.live) void this.pump(state);
    }
    for (const connection of this.connections) {
      const { expiresAt, heartbeatMs } = connection.options;
      const revalidate = connection.options.revalidate?.bind(connection.options);
      if (expiresAt !== null && now >= expiresAt) {
        // The access token ran out: the client refreshes, and comes back with its cursor.
        this.close(connection, { name: "rt.reauth" });
        continue;
      }
      if (now - connection.lastWriteAt >= heartbeatMs && connection.queue.queuedEvents === 0) {
        connection.options.transport.heartbeat();
        connection.lastWriteAt = now;
      }
      if (revalidate && now >= connection.nextRecheckAt && !connection.rechecking) {
        connection.rechecking = true;
        connection.nextRecheckAt = now + connection.options.recheckMs;
        void this.scope(() => revalidate())
          .then((result) => {
            if (connection.closed) return;
            if (!result.alive) {
              this.close(connection, { name: "rt.reauth" });
              return;
            }
            for (const topic of result.denied) {
              if (!connection.subscriptions.has(topic)) continue;
              connection.say("rt.denied", { topic });
              this.detach(connection, topic);
            }
            this.emptied(connection);
          })
          .catch(() => {
            // Could not be asked: asked again at the next recheck, not assumed.
          })
          .finally(() => {
            connection.rechecking = false;
          });
      }
    }
  }

  /**
   * Stop: tell every connection, end it, give its place back, and let go of
   * the subscriber. `final` on each close: nothing of a stopped process may
   * wait on a client (T81.1's finding, and T81.4's shutdown).
   */
  async stop(reason?: { name: string; retryMs?: () => number }): Promise<void> {
    this.stopped = true;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    for (const connection of [...this.connections]) {
      const retryMs = reason?.retryMs?.();
      this.close(
        connection,
        reason
          ? { name: reason.name, final: true, ...(retryMs !== undefined ? { retryMs } : {}) }
          : undefined,
      );
    }
    for (const end of [...this.stoppers]) end();
    // Awaited: the people this process served are reconnecting elsewhere in a
    // second or two, and must not find themselves still counted here.
    await this.seats.releaseAll();
    await this.unreport?.();
    this.unreport = null;
    const subscriber = this.subscriber;
    this.subscriber = null;
    this.ready = null;
    if (subscriber) {
      await subscriber.quit().catch(() => subscriber.disconnect());
    }
  }
}

/** A reader that has read nothing. */
export const FROM_START: Cursor = START;
