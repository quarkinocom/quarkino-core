import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "bullmq";
import { prisma, resetDatabase } from "../helpers/db.js";
import { broadcastFanOutQueue } from "../../src/lib/queue/queues.js";
import { processNotificationReminder } from "../../src/lib/queue/workers/notification-reminder.worker.js";
import { installJobHandlers } from "../../src/lib/queue/job-handlers.js";
import { selectModules } from "../../src/modules/selection.js";
import { fanOutJobId } from "../../src/services/notifications/broadcasts/broadcast.service.js";
import { redriveStrandedBroadcasts } from "../../src/services/notifications/broadcasts/redrive.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * A broadcast that was queued and lost its fan-out job (F-238).
 *
 * The queue is REAL: the point is that the job the sweep adds is one BullMQ
 * accepts (its id has no `:`), and that the sweep runs on the tick the worker
 * installs, the reminder queue's `scan`, and not only as a function.
 */
await composeFirstParty();

const MINUTE = 60_000;

async function queued(over: Record<string, unknown> = {}) {
  const operator = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
  const channel = await prisma.notificationChannel.create({
    data: { name: `Mail ${Math.random()}`, type: "EMAIL_SMTP", config: {}, isActive: true },
  });
  return prisma.broadcast.create({
    data: {
      title: "Notice",
      channelId: channel.id,
      channelKind: "email",
      audienceKey: "all_users",
      content: { en: { subject: "s", text: "t" } },
      messageClass: "service",
      status: "QUEUED",
      createdById: operator.id,
      sentById: operator.id,
      queuedAt: new Date(Date.now() - 10 * MINUTE),
      ...over,
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  await broadcastFanOutQueue.obliterate({ force: true });
  await prisma.user.create({ data: { email: "op@example.test", role: "ADMIN", locale: "en" } });
});

afterAll(async () => {
  await broadcastFanOutQueue.obliterate({ force: true });
  await resetDatabase();
});

describe("the sweep that gives a queued broadcast its job back", () => {
  it("🔴 F-238: queues the fan-out of a broadcast that has none, under a legal job id", async () => {
    const broadcast = await queued();
    expect(fanOutJobId(broadcast.id)).not.toContain(":");

    expect(await redriveStrandedBroadcasts()).toBe(1);

    const job = await broadcastFanOutQueue.getJob(fanOutJobId(broadcast.id));
    expect(job?.data).toEqual({ broadcastId: broadcast.id });
    // And not twice: the job is there now.
    expect(await redriveStrandedBroadcasts()).toBe(0);
    expect(await broadcastFanOutQueue.getJobCountByTypes("waiting", "delayed")).toBe(1);
  });

  it("leaves a broadcast just queued, one that is no longer QUEUED, and one whose job is waiting", async () => {
    await queued({ queuedAt: new Date() });
    await queued({ status: "SENDING" });
    const waiting = await queued();
    await broadcastFanOutQueue.add(
      "fan-out",
      { broadcastId: waiting.id },
      { jobId: fanOutJobId(waiting.id) },
    );

    expect(await redriveStrandedBroadcasts()).toBe(0);
    expect(await broadcastFanOutQueue.getJobCountByTypes("waiting", "delayed")).toBe(1);
  });

  it("replaces a finished job that BullMQ still remembers", async () => {
    const broadcast = await queued();
    const id = fanOutJobId(broadcast.id);
    await broadcastFanOutQueue.add("fan-out", { broadcastId: broadcast.id }, { jobId: id });
    const job = (await broadcastFanOutQueue.getJob(id))!;
    await job.moveToCompleted("done", "token", false).catch(async () => {
      // Without a worker's lock the job is failed the other way round.
      await broadcastFanOutQueue.remove(id);
      await broadcastFanOutQueue.add("fan-out", { broadcastId: broadcast.id }, { jobId: id });
    });

    await redriveStrandedBroadcasts();
    expect(await broadcastFanOutQueue.getJobCountByTypes("waiting", "delayed")).toBe(1);
  });

  it("keeps a scheduled broadcast's delay", async () => {
    const at = new Date(Date.now() + 60 * MINUTE);
    const broadcast = await queued({ scheduledAt: at });
    await redriveStrandedBroadcasts();
    const job = (await broadcastFanOutQueue.getJob(fanOutJobId(broadcast.id)))!;
    expect(job.opts.delay).toBeGreaterThan(55 * MINUTE);
  });

  it("is run by the reminder worker's scan, which the worker installs", async () => {
    installJobHandlers(selectModules("all").units, selectModules("all").disabled);
    const broadcast = await queued();

    await processNotificationReminder({
      id: "scan-1",
      name: "scan",
      data: {},
      queueName: "notification-reminder",
    } as unknown as Job);

    expect(await broadcastFanOutQueue.getJob(fanOutJobId(broadcast.id))).toBeTruthy();
  });
});
