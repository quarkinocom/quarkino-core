import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { createRedisConnection } from "../../lib/queue/connection.js";
import { START, WAKE_STOP, logKey, metaKey, stopKey, wakeChannel, type Cursor } from "./keys.js";

/**
 * A topic's log, in Redis (M81 T81.2, D81.1).
 *
 * Per topic: a Stream `rt:log:<topic>` and a hash `rt:meta:<topic>` (`epoch`,
 * `seq`, `closed`). Pub/sub delivers at most once and keeps nothing, so it is
 * used only to wake whoever is listening; what was said is in the Stream, and a
 * reader who was away asks for what it missed.
 *
 * The offset is this layer's own counter, not Redis's time-based id: a reader
 * that holds 7 and is handed 9 knows it missed one. The epoch is a random
 * string made when the log is first written; when the log was lost (it expired,
 * or Redis was emptied) the next write makes another, and a reader holding the
 * old one is told to reload rather than handed offsets that mean something
 * else.
 */

/**
 * Append and wake, as one step. Two publishers cannot be given one offset, and
 * no reader is woken for an event that is not yet in the log.
 *
 * KEYS: log, meta. ARGV: a fresh epoch (used only when the topic has none),
 * maxEvents, ttlSeconds, the event's name, its data as JSON, "1" when the event
 * closes the topic, the wake channel.
 */
const PUBLISH_SCRIPT = `
if redis.call('HGET', KEYS[2], 'closed') == '1' then
  return {-1, ''}
end
local epoch = redis.call('HGET', KEYS[2], 'epoch')
if not epoch then
  epoch = ARGV[1]
  redis.call('DEL', KEYS[1])
  redis.call('HSET', KEYS[2], 'epoch', epoch, 'seq', 0)
end
local seq = redis.call('HINCRBY', KEYS[2], 'seq', 1)
redis.call('XADD', KEYS[1], 'MAXLEN', '~', ARGV[2], seq .. '-0', 'n', ARGV[4], 'd', ARGV[5])
if ARGV[6] == '1' then
  redis.call('HSET', KEYS[2], 'closed', '1')
end
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('EXPIRE', KEYS[2], ARGV[3])
redis.call('PUBLISH', ARGV[7], seq)
return {seq, epoch}
`;

type WithPublish = Redis & {
  rtPublish(
    log: string,
    meta: string,
    epoch: string,
    maxEvents: number,
    ttlSeconds: number,
    name: string,
    data: string,
    terminal: "0" | "1",
    channel: string,
  ): Promise<[number, string]>;
};

/** How long a command may take before the store is called unreachable. */
const COMMAND_TIMEOUT_MS = 1_500;

let client: Redis | null | undefined;
const prepared = new WeakSet<Redis>();

function prepare(redis: Redis): WithPublish {
  if (!prepared.has(redis)) {
    // Loaded once per connection: ioredis sends the script's hash, and the
    // script itself only the first time the server does not know it.
    redis.defineCommand("rtPublish", { numberOfKeys: 2, lua: PUBLISH_SCRIPT });
    prepared.add(redis);
  }
  return redis as WithPublish;
}

/** The one connection this process sends the layer's commands on. */
export function realtimeRedis(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** Test seam: the store the layer talks to (`null` puts the process's own back). */
export function setRealtimeRedisForTests(next: Redis | null): void {
  client = next ?? undefined;
}

export class RealtimeStoreError extends Error {
  constructor(cause: unknown) {
    super("The real-time store could not be reached.", { cause });
  }
}

/**
 * Run one exchange with the store, bounded in time. A connection that is not
 * up queues commands without limit by default (`maxRetriesPerRequest: null`,
 * which BullMQ requires); a publisher must not wait on that, so anything that
 * does not answer in time is the store being unreachable.
 */
export async function withStore<T>(
  run: (redis: WithPublish) => Promise<T>,
  connection?: Redis,
): Promise<T> {
  const redis = connection ?? realtimeRedis();
  if (!redis) throw new RealtimeStoreError(new Error("no connection"));
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      run(prepare(redis)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), COMMAND_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    throw new RealtimeStoreError(error);
  } finally {
    clearTimeout(timer);
  }
}

export interface Appended {
  /** 0 with `closed`: nothing was appended. */
  readonly offset: number;
  readonly epoch: string;
  readonly closed: boolean;
}

export async function appendEvent(
  topic: string,
  event: { name: string; json: string; terminal: boolean },
  retention: { maxEvents: number; ttlSeconds: number },
  /** Another connection than the process's own: two publishers, in a test. */
  connection?: Redis,
): Promise<Appended> {
  const [seq, epoch] = await withStore(
    (redis) =>
      redis.rtPublish(
        logKey(topic),
        metaKey(topic),
        randomBytes(6).toString("hex"),
        retention.maxEvents,
        retention.ttlSeconds,
        event.name,
        event.json,
        event.terminal ? "1" : "0",
        wakeChannel(topic),
      ),
    connection,
  );
  return seq === -1
    ? { offset: 0, epoch: "", closed: true }
    : { offset: Number(seq), epoch: String(epoch), closed: false };
}

export interface LoggedEvent {
  readonly name: string;
  readonly offset: number;
  readonly data: unknown;
}

export interface LogRead {
  readonly events: LoggedEvent[];
  /** Where the reader is after these events. */
  readonly cursor: Cursor;
  /**
   * The reader's cursor could not be continued: the log it named is gone, or
   * no longer reaches back to it. What follows is what the log has now, and
   * the reader reloads what it shows from the API.
   */
  readonly reset: boolean;
  /** The topic has ended. True with the last events of it, and after. */
  readonly closed: boolean;
  /** The last offset the log was given: `cursor.offset` equals it once the reader has everything. */
  readonly head: number;
}

type StreamEntry = [id: string, fields: string[]];

function decode(entry: StreamEntry): LoggedEvent {
  const [id, fields] = entry;
  const values: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2) {
    values[fields[index]!] = fields[index + 1]!;
  }
  return {
    name: values.n ?? "",
    offset: Number(id.slice(0, id.indexOf("-"))),
    data: JSON.parse(values.d ?? "null") as unknown,
  };
}

/**
 * What a topic's log holds after `after`, at most `limit` events.
 *
 * The meta and the range are read in one transaction, so the head the answer
 * names is the head of the log the events came from.
 */
export async function readLog(topic: string, after: Cursor, limit: number): Promise<LogRead> {
  const result = await withStore((redis) =>
    redis
      .multi()
      .hmget(metaKey(topic), "epoch", "seq", "closed")
      .xrange(logKey(topic), "-", "+", "COUNT", 1)
      .exec(),
  );
  const [epoch, seq, closedFlag] = (result?.[0]?.[1] ?? []) as (string | null)[];
  const first = ((result?.[1]?.[1] ?? []) as StreamEntry[])[0];
  if (!epoch) {
    // No log: nothing was ever said here, or all of it is gone. A reader that
    // held something is told so.
    return { events: [], cursor: START, reset: after.epoch !== "", closed: false, head: 0 };
  }
  const head = Number(seq ?? 0);
  const oldest = first ? decode(first).offset : head + 1;
  const sameLog = after.epoch === epoch || (after.epoch === "" && after.offset === 0);
  // A gap is a reader whose next event was trimmed away, in either log.
  const reset = !sameLog || after.offset > head || after.offset + 1 < oldest;
  const from = reset ? 0 : after.offset;

  const entries = (await withStore((redis) =>
    redis.xrange(logKey(topic), `(${from}-0`, "+", "COUNT", limit),
  )) as StreamEntry[];
  const events = entries.map(decode);
  const last = events.at(-1)?.offset ?? (reset ? head : after.offset);
  return {
    events,
    cursor: { epoch, offset: last },
    reset,
    closed: closedFlag === "1",
    // An event appended between the two reads is past the head read first.
    head: Math.max(head, last),
  };
}

/**
 * Take events out of a topic's log, by their offsets: a reader who comes back
 * is not handed them again. The offsets of the others, the head and the epoch
 * do not move, so a reader past them goes on as before. How many were there.
 */
export async function removeEvents(topic: string, offsets: readonly number[]): Promise<number> {
  if (offsets.length === 0) return 0;
  return withStore((redis) => redis.xdel(logKey(topic), ...offsets.map((o) => `${o}-0`)));
}

/** Ask whoever produces a topic to stop, and wake it. Kept as long as the topic is. */
export async function writeStop(topic: string, reason: string, ttlSeconds: number): Promise<void> {
  await withStore((redis) =>
    redis
      .multi()
      .set(stopKey(topic), reason, "EX", ttlSeconds)
      .publish(wakeChannel(topic), WAKE_STOP)
      .exec(),
  );
}

/** The reason a stop was asked for, or null where none was. */
export async function readStop(topic: string): Promise<string | null> {
  return withStore((redis) => redis.get(stopKey(topic)));
}

/** Where a topic's log stands, without reading any of it. */
export async function readHead(
  topic: string,
): Promise<{ epoch: string; head: number; closed: boolean }> {
  const [epoch, seq, closed] = await withStore((redis) =>
    redis.hmget(metaKey(topic), "epoch", "seq", "closed"),
  );
  return { epoch: epoch ?? "", head: Number(seq ?? 0), closed: closed === "1" };
}
