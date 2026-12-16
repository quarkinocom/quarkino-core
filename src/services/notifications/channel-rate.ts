import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { logger } from "../../lib/logger.js";
import { createRedisConnection } from "../../lib/queue/connection.js";
import { countChannelAttemptsSince } from "../../repositories/notifications/notification.repository.js";

/**
 * A channel's rate, as a reservation (#1451).
 *
 * The cap (T41.1g) was a count then a send: the worker counted the channel's
 * attempts in the window and sent while the count was under the rate, and the
 * attempt the next count would see was written only after the provider
 * answered. Ten jobs at once read the same count and all sent, so a window
 * could carry `rate + concurrency - 1` sends, and more across processes.
 *
 * Now a send first takes a slot, in one step that nobody can interleave: a
 * sliding-window log per channel in Redis, a sorted set of the instants slots
 * were taken, which one script trims of everything older than the window,
 * counts, and adds to only while the count is under the rate. A sliding log
 * and not a fixed window, because a fixed window lets a burst at its end and
 * another at the next one's start carry twice the rate inside one window's
 * length. The instant is the store's own clock (`TIME`), so every worker
 * process measures the window by one clock.
 *
 * A slot is spent by the attempt it was taken for, whatever the provider
 * answers: a refused or failed send still reached the gateway, and the vendor
 * counts it.
 *
 * ## When the store cannot be asked
 *
 * The delivery falls back to what the cap was before: the count of the
 * channel's attempts in the window, from the database. Refusing would stop
 * every notification while Redis is down, and sending without a cap would
 * hand a paid gateway every queued message at once; the count holds the rate
 * as well as it ever did, which is up to the worker's concurrency over it.
 * Said once in the log when it starts and once when the store answers again,
 * not once per message.
 *
 * A store that comes back empty (restarted without its data) has no log: the
 * first window after it can carry what the database's count would have
 * refused. That is one window, once.
 */

/** KEYS: the channel's log. ARGV: the window in ms, the rate, a member unique to this slot. */
const RESERVE_SCRIPT = `
local now = redis.call('TIME')
local at = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', at - window)
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[2]) then
  redis.call('ZADD', KEYS[1], at, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], window)
  return 1
end
return 0
`;

type WithRateScript = Redis & {
  channelRateReserve(key: string, windowMs: number, rate: number, member: string): Promise<number>;
};

/** How long the store may take before it is called unreachable. */
const COMMAND_TIMEOUT_MS = 1_500;

export const channelRateKey = (channelId: string): string =>
  `notifications:channel-rate:${channelId}`;

const prepared = new WeakSet<Redis>();

function prepare(redis: Redis): WithRateScript {
  if (!prepared.has(redis)) {
    redis.defineCommand("channelRateReserve", { numberOfKeys: 1, lua: RESERVE_SCRIPT });
    prepared.add(redis);
  }
  return redis as WithRateScript;
}

let client: Redis | null | undefined;
let replaced: Redis | undefined;

function ownRedis(): Redis | null {
  if (replaced) return replaced;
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

/** Test seam: the store the channels' logs are kept in (`null` puts the process's own back). */
export function setChannelRateRedisForTests(next: Redis | null): void {
  replaced = next ?? undefined;
}

/**
 * Test seam: empty a channel's log, as the window passing would. For a test
 * whose subject is not the rate and that sends through one channel faster
 * than it allows.
 */
export async function forgetChannelSlotsForTests(channelId: string): Promise<void> {
  await ownRedis()?.del(channelRateKey(channelId));
}

/** Test seam: how many slots a channel's log holds now, before any trim. */
export async function channelSlotsHeldForTests(channelId: string): Promise<number> {
  return (await ownRedis()?.zcard(channelRateKey(channelId))) ?? 0;
}

/** Whether the last ask found the store unreachable: what makes the log line once, not per message. */
let degraded = false;

export interface ChannelRate {
  readonly ratePerWindow: number;
  readonly windowSeconds: number;
}

async function reserve(channelId: string, windowMs: number, rate: number): Promise<boolean> {
  const connection = ownRedis();
  if (!connection) throw new Error("no connection");
  const member = `${Date.now()}-${randomBytes(6).toString("hex")}`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const taken = await Promise.race([
      prepare(connection).channelRateReserve(channelRateKey(channelId), windowMs, rate, member),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), COMMAND_TIMEOUT_MS);
      }),
    ]);
    return taken === 1;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Take one of the channel's slots for a send now, or be told the window is
 * full. True: send, and the slot is spent. False: put the job back, as the
 * cap always did.
 */
export async function takeChannelSlot(channelId: string, rate: ChannelRate): Promise<boolean> {
  const windowMs = rate.windowSeconds * 1000;
  try {
    const taken = await reserve(channelId, windowMs, rate.ratePerWindow);
    if (degraded) {
      degraded = false;
      logger.info("channel rates are reserved in the store again");
    }
    return taken;
  } catch (error) {
    if (!degraded) {
      degraded = true;
      logger.warn(
        { err: error },
        "channel rates cannot be reserved: the store is unreachable; counting attempts in the database until it answers",
      );
    }
    const since = new Date(Date.now() - windowMs);
    return (await countChannelAttemptsSince(channelId, since)) < rate.ratePerWindow;
  }
}
