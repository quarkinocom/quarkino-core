import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Worker } from "bullmq";
import { createRedisConnection } from "../../src/lib/queue/connection.js";
import { QueueName } from "../../src/lib/queue/queue-names.js";
import { broadcastFanOutQueue, notificationDeliveryQueue } from "../../src/lib/queue/queues.js";
import { processNotificationDelivery } from "../../src/lib/queue/workers/notification-delivery.worker.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import { syncReferenceData } from "../../src/data/reference/sync.js";
import {
  createBroadcast,
  getBroadcast,
  sendBroadcast,
} from "../../src/services/notifications/broadcasts/broadcast.service.js";
import { runBroadcastFanOut } from "../../src/services/notifications/broadcasts/fan-out.js";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  FIXTURE_AUDIENCE_KEY,
  FIXTURE_BLAST_SENT,
  FIXTURE_BLAST_SLOW_RATE,
  FIXTURE_BLAST_SLOW_TYPE,
  FIXTURE_LISTS,
  fixtureBroadcastModule,
} from "../fixtures/modules/fixture-broadcast/module.js";

/**
 * A broadcast through a channel that limits to twenty a second, against a
 * real queue and a real worker (M81 T81.17, AC6).
 *
 * Nothing is mocked: the fan-out enqueues on BullMQ with the delays it
 * computed, and a worker built as the delivery worker is built (the same
 * processor, the same ten at a time) sends through a fixture provider that
 * declares the limit. What is asserted is read from the attempt rows the
 * worker wrote, by their own times. The run takes as long as the limit makes
 * it: 65 messages at twenty a second cannot end inside three seconds, and the
 * test says so, because a run that ended sooner did not keep the limit
 * however its seconds are counted.
 */
const UNITS = [...MODULES.modules, fixtureBroadcastModule];
const COMPOSED = composeUnits(selectModules(UNITS).units);
const composed = <T>(fn: () => Promise<T>): Promise<T> => runInComposition(COMPOSED, fn);

const PEOPLE = 65;
const WINDOW_MS = 1000;

let worker: Worker<NotificationDeliveryJobData>;

beforeAll(async () => {
  await notificationDeliveryQueue.obliterate({ force: true });
  await broadcastFanOutQueue.obliterate({ force: true });
});

beforeEach(async () => {
  await resetDatabase();
  FIXTURE_BLAST_SENT.length = 0;
  FIXTURE_LISTS.clear();
  await syncReferenceData(prisma, {
    modules: UNITS,
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
});

afterAll(async () => {
  await worker?.close();
  await notificationDeliveryQueue.obliterate({ force: true });
  await broadcastFanOutQueue.obliterate({ force: true });
  await resetDatabase();
});

describe("a broadcast through a channel with a rate", () => {
  it("AC6: through a channel that limits to 20 a second, no second of the run carries more than 20 sends, by the attempts' own times", async () => {
    const operator = await prisma.user.create({
      data: { email: `pacer-${process.pid}@example.test`, role: "ADMIN", locale: "en" },
    });
    const channel = await prisma.notificationChannel.create({
      data: { name: "Slow blast", type: FIXTURE_BLAST_SLOW_TYPE, config: {}, isActive: true },
    });
    await prisma.user.createMany({
      data: Array.from({ length: PEOPLE }, (_, i) => ({
        email: `paced-${process.pid}-${i}@example.test`,
        locale: "en",
      })),
    });
    const people = await prisma.user.findMany({
      where: { email: { startsWith: `paced-${process.pid}-` } },
      select: { id: true },
    });
    FIXTURE_LISTS.set(
      "paced",
      people.map((person) => person.id),
    );

    const { broadcast } = await composed(() =>
      createBroadcast(
        {
          title: "Paced",
          channelId: channel.id,
          audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "paced" } },
          class: "service",
          confirmService: true,
          content: { en: { subject: "A notice", text: "Hello." } },
        },
        operator.id,
      ),
    );
    await composed(() => sendBroadcast(broadcast.id, operator.id));

    // The delivery worker's own processor and concurrency, inside the
    // composition a worker process of this instance has.
    worker = new Worker<NotificationDeliveryJobData>(
      QueueName.NotificationDelivery,
      (job, token) => composed(() => processNotificationDelivery(job, token)),
      { connection: createRedisConnection(), concurrency: 10 },
    );
    await worker.waitUntilReady();

    expect(await composed(() => runBroadcastFanOut(broadcast.id))).toBe("finished");
    await vi.waitFor(
      async () => {
        const now = await composed(() => getBroadcast(broadcast.id));
        expect(now.broadcast.status).toBe("SENT");
      },
      { timeout: 60_000, interval: 100 },
    );

    const counts = (await composed(() => getBroadcast(broadcast.id))).broadcast.counts;
    // Finished by the real worker, so the counts are the ones kept on its row (review Q8).
    expect(counts).toEqual({
      total: PEOPLE,
      sent: PEOPLE,
      failed: 0,
      skipped: 0,
      pending: 0,
      final: true,
    });

    const attempts = await prisma.notificationAttempt.findMany({
      where: { delivery: { broadcastId: broadcast.id }, outcome: "OK" },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    });
    // The premise: one send per person, and each is an attempt with a time.
    expect(attempts).toHaveLength(PEOPLE);
    const times = attempts.map((attempt) => attempt.createdAt.getTime());

    // Every second of the run, wherever it is taken to begin: the second
    // that starts at each send holds that send and at most nineteen more.
    // Read 100 ms short of a second. The rate is held where a slot is taken
    // (#1451, on the store's clock), and an attempt's time is written after
    // the send, a database write and a provider call later; on the runner
    // that gap put a 21st attempt inside one second (pipeline 8781), with the
    // reservation holding. A count-then-send burst lands within milliseconds,
    // so the margin cannot hide one; `channel-rate-reservation.test.ts` holds
    // the slots themselves.
    const measured = WINDOW_MS - 100;
    const busiest = Math.max(
      ...times.map((from) => times.filter((at) => at >= from && at < from + measured).length),
    );
    expect(
      busiest,
      `the attempts' times, from the first: ${times.map((at) => at - times[0]!).join(", ")}`,
    ).toBeLessThanOrEqual(FIXTURE_BLAST_SLOW_RATE);

    // And it took the time the limit makes it take. Without this the line
    // above is satisfied by a run nobody limited on a machine slow enough.
    const fullWindows = Math.floor((PEOPLE - 1) / FIXTURE_BLAST_SLOW_RATE);
    expect(times.at(-1)! - times[0]!).toBeGreaterThanOrEqual(fullWindows * WINDOW_MS);
  }, 120_000);
});
