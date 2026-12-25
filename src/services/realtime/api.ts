import { logger } from "../../lib/logger.js";
import { BadRequestError, ConflictError, ServiceUnavailableError } from "../../utils/app-error.js";
import { isFeatureEnabled } from "../features/feature-state.js";
import { isLiveKind, type AnyStreamKind } from "./define.js";
import { formatCursor, formatTopic, liveChannel, parseCursor, parseTopic } from "./keys.js";
import {
  RealtimeStoreError,
  appendEvent,
  readLog,
  readStop,
  removeEvents,
  withStore,
  writeStop,
} from "./log.js";
import { declaredKind, type DeclaredKind } from "./registry.js";
import { noteRealtime } from "./stats.js";
import { createWriter, type StreamWriter, type WriterOptions } from "./writer.js";

/**
 * What a module calls to say something on a stream, and to read one without a
 * connection (M81 T81.2). The API process and the worker both call it: a
 * streamed answer is produced by a job, and read by a connection in another
 * process (D81.3).
 */

/** The feature that switches the whole layer off. */
export const REALTIME_FEATURE = "realtime";

/** An event's data, as JSON, is no larger than this. A stream carries pieces, not documents. */
export const MAX_EVENT_BYTES = 16 * 1024;

const READ_LIMIT = { default: 500, max: 1_000 };

export interface PublishedEvent {
  /**
   * 0 where nothing was published: the layer is off, or its store could not be
   * reached. Also 0 for every event of a live kind, which has no log to place
   * it in: there only `strict` tells one that went out from one that did not.
   */
  readonly offset: number;
  readonly epoch: string;
}

export interface StreamEvent {
  readonly name: string;
  readonly offset: number;
  readonly data: unknown;
}

export interface PublishOptions {
  /**
   * Reject where the event could not be published. Without it a publish while
   * the layer is off or its store is unreachable resolves with offset 0: what
   * the caller was doing does not fail because nobody could be told.
   */
  readonly strict?: boolean;
}

export interface TopicRead {
  readonly events: StreamEvent[];
  /** `<epoch>:<offset>`: what a reader hands back to go on from here. */
  readonly cursor: string;
  /** The cursor given could not be continued: reload from the API, then go on from `cursor`. */
  readonly reset: boolean;
  /** The topic has ended, and `events` reach its last. */
  readonly closed: boolean;
}

export interface RealtimeApi {
  /** Append one event. Refused for an undeclared kind or name, data off its schema, a closed topic. */
  publish(
    topic: string,
    event: { name: string; data: unknown },
    options?: PublishOptions,
  ): Promise<PublishedEvent>;
  /**
   * Read from a cursor, without a connection: the catch-up read, and what a
   * test asserts on. Refused for a live kind, which keeps nothing to read.
   */
  read(topic: string, options?: { after?: string | null; limit?: number }): Promise<TopicRead>;
  /**
   * Take events out of a topic's log by their offsets, so that no reader who
   * comes back is handed them: what a module said that must not be said again
   * (a message's text, once it was redacted). A socket that already received
   * an event keeps it. Every other offset stays as it was, so a reader's
   * cursor still holds; one that reads past a removed offset sees a gap.
   * Answers how many were removed. Refused for a live kind; a store that cannot
   * be reached is a 503, whatever the feature switches say, since the log may
   * hold the events whether or not the layer is on now.
   */
  forget(topic: string, offsets: readonly number[]): Promise<number>;
  /** Ask the producer of a topic to stop. Best effort: the producer decides. Not for a live kind. */
  requestStop(topic: string, reason?: string): Promise<void>;
  /** Whether a stop was asked for on a topic, and why. */
  stopRequested(topic: string): Promise<string | null>;
  /** A topic name from a kind and an id; refuses an id outside the pattern. */
  topic(kind: AnyStreamKind, id: string): string;
  /**
   * A writer that joins pieces arriving faster than `flushMs` into one event
   * (default 40 ms). Not for a live kind: it has no pieces to join.
   */
  writer(topic: string, options?: WriterOptions): StreamWriter;
}

const NOT_PUBLISHED: PublishedEvent = Object.freeze({ offset: 0, epoch: "" });

/** What could not be said, by why: read by the operator's view (T81.4) and by tests. */
const lost = { featureOff: 0, storeUnreachable: 0 };

export function realtimeLosses(): Readonly<typeof lost> {
  return { ...lost };
}

export function resetRealtimeLossesForTests(): void {
  lost.featureOff = 0;
  lost.storeUnreachable = 0;
  switches.clear();
  storeDown = false;
}

/**
 * A feature's state, remembered for a moment. A publish per piece of text must
 * not be a read of the flags per piece; two seconds is how long a switch that
 * was just thrown may still be ignored.
 */
const SWITCH_TTL_MS = 2_000;
const switches = new Map<string, { on: boolean; until: number }>();

async function switchedOn(feature: string, read: () => Promise<boolean>): Promise<boolean> {
  const now = Date.now();
  const known = switches.get(feature);
  if (known && known.until > now) return known.on;
  const on = await read();
  switches.set(feature, { on, until: now + SWITCH_TTL_MS });
  return on;
}

/** Whether the layer, and this kind of it, is switched on. */
export async function kindSwitchedOn(kind: AnyStreamKind): Promise<boolean> {
  if (!(await switchedOn(REALTIME_FEATURE, () => isFeatureEnabled(REALTIME_FEATURE)))) {
    return false;
  }
  const own = kind.feature;
  return own === undefined || switchedOn(own, () => isFeatureEnabled(own));
}

/** Logged once on the way down and once on the way up, not once per event. */
let storeDown = false;
function noteStore(down: boolean, error?: unknown): void {
  if (down === storeDown) return;
  storeDown = down;
  if (down) {
    logger.error({ err: error }, "real-time: the store is unreachable; events are being dropped");
  } else {
    logger.warn("real-time: the store is reachable again");
  }
}

function declaredFor(topic: string): { declared: DeclaredKind; id: string } {
  const parsed = parseTopic(topic);
  if (!parsed) throw new BadRequestError({ messageKey: "realtime.invalid_topic" });
  const declared = declaredKind(parsed.kind);
  if (!declared) {
    throw new BadRequestError({
      messageKey: "realtime.unknown_kind",
      params: { kind: parsed.kind },
    });
  }
  return { declared, id: parsed.id };
}

/** What a live kind cannot do: be read back, be written in joined pieces, be asked to stop. */
function refuseLive(declared: DeclaredKind): void {
  if (isLiveKind(declared.kind)) {
    throw new BadRequestError({
      messageKey: "realtime.live_kind_not_readable",
      params: { kind: declared.kind.key },
    });
  }
}

/** Said to whoever reads the topic now: published on its channel, written nowhere. */
async function say(topic: string, name: string, json: string): Promise<void> {
  // The event's name and its data as JSON, already encoded: the hub parses the
  // envelope once, and hands the data on as it was validated.
  await withStore((redis) =>
    redis.publish(liveChannel(topic), `{"n":${JSON.stringify(name)},"d":${json}}`),
  );
}

async function publish(
  topic: string,
  event: { name: string; data: unknown },
  options: PublishOptions = {},
): Promise<PublishedEvent> {
  const { declared } = declaredFor(topic);
  const { kind } = declared;
  const validate = declared.validators.get(event.name);
  if (!validate) {
    throw new BadRequestError({
      messageKey: "realtime.unknown_event",
      params: { kind: kind.key, event: String(event.name) },
    });
  }
  // 🔒 Before anything reaches the store: nothing is published that the kind's
  // schema does not describe.
  if (!validate(event.data)) {
    const problems = (validate.errors ?? [])
      .map((error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`)
      .join("; ");
    throw new BadRequestError({
      messageKey: "realtime.invalid_event",
      params: { kind: kind.key, event: event.name, problems },
    });
  }
  const json = JSON.stringify(event.data);
  if (Buffer.byteLength(json, "utf8") > MAX_EVENT_BYTES) {
    throw new BadRequestError({
      messageKey: "realtime.event_too_large",
      params: { maxBytes: MAX_EVENT_BYTES },
    });
  }

  const unavailable = () => new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
  if (!(await kindSwitchedOn(kind))) {
    lost.featureOff += 1;
    noteRealtime("droppedFeatureOff");
    if (options.strict) throw unavailable();
    return NOT_PUBLISHED;
  }

  if (isLiveKind(kind)) {
    try {
      await say(topic, event.name, json);
      noteStore(false);
    } catch (error) {
      lost.storeUnreachable += 1;
      noteRealtime("droppedStoreUnreachable");
      noteStore(true, error);
      if (options.strict) throw unavailable();
      return NOT_PUBLISHED;
    }
    noteRealtime("published");
    return NOT_PUBLISHED;
  }

  let appended;
  try {
    appended = await appendEvent(
      topic,
      { name: event.name, json, terminal: kind.terminal.includes(event.name) },
      kind.retention,
    );
    noteStore(false);
  } catch (error) {
    lost.storeUnreachable += 1;
    noteRealtime("droppedStoreUnreachable");
    noteStore(true, error);
    if (options.strict) throw unavailable();
    return NOT_PUBLISHED;
  }
  if (appended.closed) throw new ConflictError({ messageKey: "realtime.topic_closed" });
  noteRealtime("published");
  return { offset: appended.offset, epoch: appended.epoch };
}

async function read(
  topic: string,
  options: { after?: string | null; limit?: number } = {},
): Promise<TopicRead> {
  refuseLive(declaredFor(topic).declared);
  const after = parseCursor(options.after);
  const limit = Math.min(Math.max(options.limit ?? READ_LIMIT.default, 1), READ_LIMIT.max);
  // A cursor that is not one names no place in any log: the reader starts over.
  let log;
  try {
    log = await readLog(topic, after ?? { epoch: "?", offset: 0 }, limit);
  } catch (error) {
    if (!(error instanceof RealtimeStoreError)) throw error;
    // A reader asked a question, and "nothing" would be a wrong answer to it.
    noteStore(true, error);
    throw new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
  }
  return {
    events: log.events,
    cursor: formatCursor(log.cursor),
    reset: log.reset,
    closed: log.closed && log.cursor.offset >= log.head,
  };
}

async function forget(topic: string, offsets: readonly number[]): Promise<number> {
  refuseLive(declaredFor(topic).declared);
  const valid = offsets.filter((o) => Number.isSafeInteger(o) && o > 0);
  try {
    return await removeEvents(topic, valid);
  } catch (error) {
    if (!(error instanceof RealtimeStoreError)) throw error;
    noteStore(true, error);
    throw new ServiceUnavailableError({ messageKey: "realtime.unavailable" });
  }
}

async function requestStop(topic: string, reason = "requested"): Promise<void> {
  const { declared } = declaredFor(topic);
  refuseLive(declared);
  const { kind } = declared;
  if (isLiveKind(kind)) return;
  try {
    await writeStop(topic, reason.slice(0, 200), kind.retention.ttlSeconds);
  } catch (error) {
    // Best effort, as the contract says: the producer finishes by itself.
    noteStore(true, error);
  }
}

async function stopRequested(topic: string): Promise<string | null> {
  try {
    return await readStop(topic);
  } catch {
    return null;
  }
}

function topicOf(kind: AnyStreamKind, id: string): string {
  const topic = formatTopic(kind.key, id);
  if (topic === null) throw new BadRequestError({ messageKey: "realtime.invalid_topic" });
  return topic;
}

export const realtimeApi: RealtimeApi = Object.freeze({
  // Declared below this module's own functions: the writer publishes through them.
  writer: (topic: string, options: WriterOptions = {}) => {
    // Only a live kind is refused here: a topic that is not one fails on its first write, as before.
    const declared = declaredKind(parseTopic(topic)?.kind ?? "");
    if (declared) refuseLive(declared);
    return createWriter(topic, options, { publish, stopRequested, switchedOn: kindSwitchedOn });
  },
  publish,
  read,
  forget,
  requestStop,
  stopRequested,
  topic: topicOf,
});
