import { createServer, type Server } from "node:net";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRedisConnection } from "../../src/lib/queue/connection.js";
import { logger } from "../../src/lib/logger.js";
import {
  channelRateKey,
  setChannelRateRedisForTests,
  takeChannelSlot,
} from "../../src/services/notifications/channel-rate.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * A channel's slots (#1451): taken in one step from a sliding-window log in
 * Redis, and, while the store cannot be asked, counted from the attempts in
 * the database as the cap always was.
 */

const RATE = { ratePerWindow: 7, windowSeconds: 60 };

let redis: Redis;
let counter = 0;
const aChannel = () => `channel-rate-${process.pid}-${Date.now()}-${(counter += 1)}`;

beforeAll(() => {
  redis = createRedisConnection();
});
afterAll(async () => {
  setChannelRateRedisForTests(null);
  await redis.quit();
});
afterEach(() => {
  setChannelRateRedisForTests(null);
  vi.restoreAllMocks();
});

describe("the reservation", () => {
  it("of forty asked for at once through a channel of seven, exactly seven are given, and the log lasts no longer than its window", async () => {
    const channel = aChannel();
    const answers = await Promise.all(
      Array.from({ length: 40 }, () => takeChannelSlot(channel, RATE)),
    );
    expect(answers.filter(Boolean)).toHaveLength(7);
    expect(await redis.zcard(channelRateKey(channel))).toBe(7);
    const ttl = await redis.pttl(channelRateKey(channel));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it("a slot frees when the one it waits on leaves the window, and not before", async () => {
    const channel = aChannel();
    const key = channelRateKey(channel);
    const rate = { ratePerWindow: 2, windowSeconds: 60 };
    expect(await takeChannelSlot(channel, rate)).toBe(true);
    expect(await takeChannelSlot(channel, rate)).toBe(true);
    expect(await takeChannelSlot(channel, rate)).toBe(false);

    // The older of the two, moved to the window's edge: still inside.
    const [oldest] = await redis.zrange(key, "0", "0");
    const [seconds] = (await redis.time()) as [number | string, number | string];
    const now = Number(seconds) * 1000;
    await redis.zadd(key, now - 59_000, oldest!);
    expect(await takeChannelSlot(channel, rate)).toBe(false);
    // Past it: trimmed, and its slot is the next send's.
    await redis.zadd(key, now - 61_000, oldest!);
    expect(await takeChannelSlot(channel, rate)).toBe(true);
    expect(await takeChannelSlot(channel, rate)).toBe(false);
  });

  it("each channel has a log of its own", async () => {
    const one = aChannel();
    const other = aChannel();
    const rate = { ratePerWindow: 1, windowSeconds: 60 };
    expect(await takeChannelSlot(one, rate)).toBe(true);
    expect(await takeChannelSlot(one, rate)).toBe(false);
    expect(await takeChannelSlot(other, rate)).toBe(true);
  });
});

async function closedPort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("with the store unreachable", () => {
  let refusing: Redis;
  let hanging: Redis;

  beforeAll(async () => {
    const port = await closedPort();
    // Refuses at once.
    refusing = new Redis({
      port,
      host: "127.0.0.1",
      connectTimeout: 150,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    refusing.on("error", () => {});
    // Queues every command for ever, as the queue's own connection does
    // (`maxRetriesPerRequest: null`) while the store is down.
    hanging = new Redis({
      port,
      host: "127.0.0.1",
      maxRetriesPerRequest: null,
      retryStrategy: () => 200,
      lazyConnect: true,
    });
    hanging.on("error", () => {});
  });
  afterAll(() => {
    refusing.disconnect();
    hanging.disconnect();
  });
  beforeEach(async () => {
    await resetDatabase();
  });

  /** A channel with `sent` attempts in the last minute, in the database. */
  async function channelWithAttempts(sent: number) {
    const channel = await prisma.notificationChannel.create({
      data: { name: `Fallback ${aChannel()}`, type: "EMAIL_SMTP", config: {}, isActive: true },
    });
    const delivery = await prisma.notificationDelivery.create({
      data: {
        eventKey: "order.confirmation",
        channelType: "EMAIL_SMTP",
        channelId: channel.id,
        audience: "USER",
        recipient: "someone@example.com",
        status: "QUEUED",
        dedupeKey: `fallback-${aChannel()}`,
      },
    });
    for (let attemptNumber = 1; attemptNumber <= sent; attemptNumber += 1) {
      await prisma.notificationAttempt.create({
        data: {
          deliveryId: delivery.id,
          routePosition: 0,
          attemptNumber,
          channelId: channel.id,
          channelType: "EMAIL_SMTP",
          outcome: "OK",
        },
      });
    }
    return channel.id;
  }

  it("falls back to counting the channel's attempts in the database: under the rate it sends, at it it waits; said once, and once when the store answers again", async () => {
    const warn = vi.spyOn(logger, "warn");
    const info = vi.spyOn(logger, "info");
    const rate = { ratePerWindow: 2, windowSeconds: 60 };
    setChannelRateRedisForTests(refusing);

    expect(await takeChannelSlot(await channelWithAttempts(1), rate)).toBe(true);
    expect(await takeChannelSlot(await channelWithAttempts(2), rate)).toBe(false);
    const said = (spy: typeof warn, text: string) =>
      spy.mock.calls.filter((call) => JSON.stringify(call).includes(text)).length;
    expect(said(warn, "channel rates cannot be reserved")).toBe(1);

    setChannelRateRedisForTests(null);
    expect(await takeChannelSlot(aChannel(), rate)).toBe(true);
    expect(await takeChannelSlot(aChannel(), rate)).toBe(true);
    expect(said(info, "reserved in the store again")).toBe(1);
  });

  it("a store that holds the command instead of refusing it is given up on in a second and a half", async () => {
    setChannelRateRedisForTests(hanging);
    const started = Date.now();
    expect(await takeChannelSlot(await channelWithAttempts(0), RATE)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_500);
  });
});
