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
  sendBroadcast,
} from "../../src/services/notifications/broadcasts/broadcast.service.js";
import { runBroadcastFanOut } from "../../src/services/notifications/broadcasts/fan-out.js";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  FIXTURE_AUDIENCE_KEY,
  FIXTURE_BLAST_SENT,
  FIXTURE_BLAST_TIGHT_RATE,
  FIXTURE_BLAST_TIGHT_TYPE,
  FIXTURE_LISTS,
  fixtureBroadcastModule,
} from "../fixtures/modules/fixture-broadcast/module.js";

/**
 * A channel's rate is a reservation, not a count (#1451).
 *
 * More jobs than the channel's rate are released at once to a worker built as
 * the delivery worker is (its processor, ten at a time), through a channel
 * that allows five a second. Counted then sent, the ten read the same count
 * and all send in the first instant; reserved, five take the window and the
 * rest wait for it to slide. What is asserted is when the provider was asked
 * to send, by its own clock.
 *
 * The slot is taken in the store an instant before the send, with one
 * database write between them, so each window is read that much short
 * (`MEASURE_MS`): a send whose slot was taken just inside the window and that
 * reached the provider a few milliseconds later is not counted twice. A burst
 * of a count-then-send is ten in a few milliseconds, which no margin hides.
 */
const UNITS = [...MODULES.modules, fixtureBroadcastModule];
const COMPOSED = composeUnits(selectModules(UNITS).units);
const composed = <T>(fn: () => Promise<T>): Promise<T> => runInComposition(COMPOSED, fn);

/** More than the rate, fewer than two windows' worth: one window slides once. */
const PEOPLE = 8;
const WINDOW_MS = 1000;
const MEASURE_MS = WINDOW_MS - 50;

let worker: Worker<NotificationDeliveryJobData> | undefined;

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

describe("a channel's rate, with more jobs at once than it allows", () => {
  it("ten at a time through a channel of five a second: no window carries more than five sends, and the run takes the window it must", async () => {
    const operator = await prisma.user.create({
      data: { email: `reserver-${process.pid}@example.test`, role: "ADMIN", locale: "en" },
    });
    const channel = await prisma.notificationChannel.create({
      data: { name: "Tight blast", type: FIXTURE_BLAST_TIGHT_TYPE, config: {}, isActive: true },
    });
    await prisma.user.createMany({
      data: Array.from({ length: PEOPLE }, (_, i) => ({
        email: `reserved-${process.pid}-${i}@example.test`,
        locale: "en",
      })),
    });
    const people = await prisma.user.findMany({
      where: { email: { startsWith: `reserved-${process.pid}-` } },
      select: { id: true },
    });
    FIXTURE_LISTS.set(
      "reserved",
      people.map((person) => person.id),
    );
    const { broadcast } = await composed(() =>
      createBroadcast(
        {
          title: "Burst",
          channelId: channel.id,
          audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "reserved" } },
          class: "service",
          confirmService: true,
          content: { en: { subject: "A notice", text: "Hello." } },
        },
        operator.id,
      ),
    );
    await composed(() => sendBroadcast(broadcast.id, operator.id));
    expect(await composed(() => runBroadcastFanOut(broadcast.id))).toBe("finished");

    // The fan-out spaced the jobs at the channel's rate. Released together,
    // nothing but the cap stands between them and the provider.
    for (const job of await notificationDeliveryQueue.getDelayed()) await job.promote();
    // Broadcast jobs carry a priority: released, they wait as prioritized.
    expect(await notificationDeliveryQueue.getDelayedCount()).toBe(0);
    expect(await notificationDeliveryQueue.getJobCountByTypes("waiting", "prioritized")).toBe(
      PEOPLE,
    );

    worker = new Worker<NotificationDeliveryJobData>(
      QueueName.NotificationDelivery,
      (job, token) => composed(() => processNotificationDelivery(job, token)),
      { connection: createRedisConnection(), concurrency: 10 },
    );
    await vi.waitFor(
      () =>
        expect(FIXTURE_BLAST_SENT.filter((s) => s.type === FIXTURE_BLAST_TIGHT_TYPE)).toHaveLength(
          PEOPLE,
        ),
      { timeout: 10_000, interval: 25 },
    );
    await worker.close();
    worker = undefined;

    const times = FIXTURE_BLAST_SENT.filter((sent) => sent.type === FIXTURE_BLAST_TIGHT_TYPE)
      .map((sent) => sent.at)
      .sort((a, b) => a - b);
    const busiest = Math.max(
      ...times.map((from) => times.filter((at) => at >= from && at < from + MEASURE_MS).length),
    );
    expect(
      busiest,
      `sends at +${times.map((at) => at - times[0]!).join(", +")} ms`,
    ).toBeLessThanOrEqual(FIXTURE_BLAST_TIGHT_RATE);
    // Without this, a run nobody limited on a slow enough machine passes the line above.
    expect(times.at(-1)! - times[0]!).toBeGreaterThanOrEqual(MEASURE_MS);
  }, 30_000);
});
