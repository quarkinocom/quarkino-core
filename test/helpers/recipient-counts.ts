import { createRedisConnection } from "../../src/lib/queue/connection.js";

/**
 * Forget every helpdesk recipient's daily count (#183 D3 review). The count is
 * a day long and Redis is not flushed between tests or runs, so a file that
 * emails one fixed test address would otherwise refuse it after five sends,
 * in this run or the next. Only the recipient counters go; nothing else.
 */
export async function resetRecipientCounts(): Promise<void> {
  const redis = createRedisConnection();
  try {
    const keys = await counterKeys(redis);
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
}

/** The recipient counters' keys as stored, for a test that asserts what they hold. */
export async function recipientCounterKeys(): Promise<string[]> {
  const redis = createRedisConnection();
  try {
    return await counterKeys(redis);
  } finally {
    redis.disconnect();
  }
}

async function counterKeys(redis: ReturnType<typeof createRedisConnection>): Promise<string[]> {
  const found: string[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", "*helpdesk:mail:r:*", "COUNT", 500);
    cursor = next;
    found.push(...keys);
  } while (cursor !== "0");
  return found;
}
