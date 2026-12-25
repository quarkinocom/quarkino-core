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
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", "*helpdesk:mail:r:*", "COUNT", 500);
      cursor = next;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== "0");
  } finally {
    redis.disconnect();
  }
}
