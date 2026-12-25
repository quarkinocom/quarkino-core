import { Redis } from "ioredis";
import { liveChannel } from "../../src/services/realtime/keys.js";

/**
 * A raw listener on live topics' Redis channels (#183 D7): what the layer
 * published for a live kind, whoever reads it, with no audience in between.
 * For asserting that something was, or was NOT, published.
 *
 * A "nothing was said" assertion never waits on a timeout: the test says a
 * sentinel on the same channel afterwards ({@link LiveListener.sentinel}), and
 * the next message must be it. Redis delivers one connection's messages on
 * one channel in order, so anything said before the sentinel arrives first.
 */
export interface LiveMessage {
  topic: string;
  name: string;
  data: unknown;
}

export interface LiveListener {
  next(timeoutMs?: number): Promise<LiveMessage>;
  /** Say a sentinel on `topic`'s channel; the next message on it must be the sentinel. */
  sentinel(topic: string): Promise<void>;
  close(): Promise<void>;
}

const SENTINEL = "__sentinel__";
export const isSentinel = (m: LiveMessage) => m.name === SENTINEL;

export async function listenLive(topics: readonly string[]): Promise<LiveListener> {
  const sub = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
  const pub = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
  const queue: LiveMessage[] = [];
  const waiters: ((m: LiveMessage) => void)[] = [];
  const byChannel = new Map(topics.map((t) => [liveChannel(t), t]));
  sub.on("message", (channel: string, raw: string) => {
    const { n, d } = JSON.parse(raw) as { n: string; d: unknown };
    const message = { topic: byChannel.get(channel) ?? channel, name: n, data: d };
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  await sub.subscribe(...byChannel.keys());
  return {
    next(timeoutMs = 3_000) {
      const held = queue.shift();
      if (held) return Promise.resolve(held);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no live message within ${timeoutMs} ms`)),
          timeoutMs,
        );
        waiters.push((m) => {
          clearTimeout(timer);
          resolve(m);
        });
      });
    },
    async sentinel(topic) {
      await pub.publish(liveChannel(topic), JSON.stringify({ n: SENTINEL, d: null }));
    },
    async close() {
      sub.disconnect();
      pub.disconnect();
    },
  };
}
