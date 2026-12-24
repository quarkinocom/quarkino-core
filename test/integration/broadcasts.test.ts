import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";
import type { FanOutPoint } from "../../src/services/notifications/broadcasts/fan-out.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { MODULES } = await import("../../src/modules/index.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");
const {
  cancelBroadcast,
  createBroadcast,
  fanOutJobId,
  getBroadcast,
  listBroadcastDeliveries,
  listBroadcasts,
  previewBroadcast,
  sendBroadcast,
} = await import("../../src/services/notifications/broadcasts/broadcast.service.js");
const { BROADCAST_DELIVERY_PRIORITY, BROADCAST_PAGE_SIZE, broadcastDedupeKey, runBroadcastFanOut } =
  await import("../../src/services/notifications/broadcasts/fan-out.js");
const { NO_IDENTITY_ON_CHANNEL } =
  await import("../../src/services/notifications/channels/reach.js");
const { NO_MARKETING_CONSENT, deliveryJobIdFor } =
  await import("../../src/services/notifications/notify.js");
const { BROADCAST_CANCELLED_REASON, failBroadcast, queueDraftBroadcast } =
  await import("../../src/repositories/notifications/broadcast.repository.js");
const { onBroadcastFanOutFailed } =
  await import("../../src/lib/queue/workers/broadcast-fan-out.worker.js");
const { settleBroadcast } = await import("../../src/services/notifications/broadcasts/settle.js");
const { ConflictError } = await import("../../src/utils/app-error.js");
const { smsPartsFor } = await import("../../src/services/notifications/sms-parts.js");
const {
  FIXTURE_AUDIENCE_KEY,
  FIXTURE_BLAST_DURING_SEND,
  FIXTURE_BLAST_REFUSED,
  FIXTURE_BLAST_SENT,
  FIXTURE_BLAST_TYPE,
  FIXTURE_COUNT_HOLD,
  FIXTURE_LISTS,
  FIXTURE_PAGES_READ,
  fixtureBroadcastModule,
} = await import("../fixtures/modules/fixture-broadcast/module.js");
const { FIXTURE_CHAT_SENT, FIXTURE_CHAT_TYPE, MESSENGER, fixtureMessengerModule } =
  await import("../fixtures/modules/fixture-messenger/module.js");
const { ValidationError } = await import("../../src/utils/app-error.js");
const { ALL_USERS_AUDIENCE, WITH_IDENTITY_AUDIENCE } =
  await import("../../src/services/notifications/broadcasts/audiences.js");
const { holdsARole, holdsNoRole } = await import("../../src/services/authz/role-holder.js");

/**
 * A broadcast, end to end, below the routes (M81 T81.17).
 *
 * The instance is the first-party modules and two fixtures: one contributes
 * what a gateway's module would (a channel provider that keeps what it is
 * asked to send) and an audience a test fills, the other a chat provider that
 * addresses an outside identity. The services are called as the routes call
 * them; the queue is held, so the fan-out and every delivery job run here, in
 * the order a test puts them, inside the composition a worker of this
 * instance would have. That is what lets a test stop the fan-out between two
 * statements and start it again.
 *
 * The held queue keeps BullMQ's one rule that matters here: a job whose id is
 * already there is not added again (`jobs()` keeps the first of each id).
 * The pacing against a real queue and a real worker is
 * `broadcast-pacing.test.ts`; the routes are
 * `test/endpoint/admin/broadcasts.test.ts`.
 */
const UNITS = [...MODULES.modules, fixtureBroadcastModule, fixtureMessengerModule];
const COMPOSED = composeUnits(selectModules(UNITS).units);
const composed = <T>(fn: () => Promise<T>): Promise<T> => runInComposition(COMPOSED, fn);

let app: FastifyInstance;
let operatorId: string;
let n = 0;

beforeAll(async () => {
  app = await buildApp({ modules: UNITS });
  await app.ready();
}, 120_000);
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  FIXTURE_BLAST_SENT.length = 0;
  FIXTURE_CHAT_SENT.length = 0;
  FIXTURE_BLAST_REFUSED.clear();
  FIXTURE_BLAST_DURING_SEND.run = null;
  FIXTURE_LISTS.clear();
  FIXTURE_PAGES_READ.length = 0;
  Object.assign(FIXTURE_COUNT_HOLD, { until: null, arrived: 0, onArrive: null });
  await syncReferenceData(prisma, {
    modules: UNITS,
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  const operator = await prisma.user.create({
    data: {
      email: `operator-${process.pid}-${++n}@example.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      locale: "en",
    },
  });
  operatorId = operator.id;
});

/** A channel of the fixture's email provider, as an operator would have configured it. */
const blastChannel = () =>
  prisma.notificationChannel.create({
    data: { name: `Blast ${++n}`, type: FIXTURE_BLAST_TYPE, config: {}, isActive: true },
  });

/** `count` accounts with an email address, on the fixture's list `list`. */
async function people(count: number, list = "everybody"): Promise<string[]> {
  const stamp = `${process.pid}-${++n}`;
  await prisma.user.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      email: `person-${stamp}-${i}@example.test`,
      locale: "en",
    })),
  });
  const rows = await prisma.user.findMany({
    where: { email: { startsWith: `person-${stamp}-` } },
    select: { id: true },
  });
  const ids = rows.map((row) => row.id);
  FIXTURE_LISTS.set(list, [...(FIXTURE_LISTS.get(list) ?? []), ...ids]);
  return ids;
}

async function draft(
  channelId: string,
  changes: { class?: "service" | "marketing"; list?: string } = {},
) {
  const { broadcast } = await composed(() =>
    createBroadcast(
      {
        title: "The spring notice",
        channelId,
        audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: changes.list ?? "everybody" } },
        class: changes.class ?? "service",
        confirmService: true,
        content: { en: { subject: "A notice", text: "We are moving.\nSee you there." } },
      },
      operatorId,
    ),
  );
  return broadcast.id;
}

const send = (id: string) => composed(() => sendBroadcast(id, operatorId));
const fanOut = (id: string, at?: (point: FanOutPoint, page: number) => void | Promise<void>) =>
  composed(() => runBroadcastFanOut(id, at ? { at } : {}));

interface HeldJob {
  data: NotificationDeliveryJobData;
  opts: { jobId: string; delay?: number; priority?: number };
}

/** The delivery jobs on the held queue, as BullMQ would hold them: one per job id. */
function jobs(): HeldJob[] {
  const seen = new Map<string, HeldJob>();
  for (const [, data, opts] of queues.notificationDeliveryQueue.add.mock.calls as [
    string,
    NotificationDeliveryJobData,
    HeldJob["opts"],
  ][]) {
    if (!seen.has(opts.jobId)) seen.set(opts.jobId, { data, opts });
  }
  return [...seen.values()];
}

/** Run held jobs as the delivery worker would, each once. */
/**
 * Runs the jobs as the delivery worker would: several at a time, each once.
 * Ten at once, as the delivery worker runs them (`notification-delivery.worker.ts`),
 * and not one by one: 250 in a row took 17 to 20 seconds on the runner of !326,
 * past the case's limit.
 */
const WORKER_CONCURRENCY = 10;
async function work(held: readonly HeldJob[]): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < held.length) {
      const job = held[next++]!;
      await composed(() =>
        processNotificationDelivery({
          data: job.data,
          opts: { attempts: 1 },
          attemptsMade: 0,
        } as unknown as Job<NotificationDeliveryJobData>),
      ).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: WORKER_CONCURRENCY }, lane));
}

const deliveriesOf = (broadcastId: string) =>
  prisma.notificationDelivery.findMany({
    where: { broadcastId },
    select: { id: true, userId: true, status: true, error: true, dedupeKey: true },
  });
/** The five counts, without `final`: which of the two a read answered is asserted where it is the subject (review Q8). */
const countsOf = async (id: string) => {
  const { final: _final, ...counts } = (await composed(() => getBroadcast(id))).broadcast.counts;
  return counts;
};
const finalOf = async (id: string) =>
  (await composed(() => getBroadcast(id))).broadcast.counts.final;
const keptOn = (id: string) =>
  prisma.broadcast.findUniqueOrThrow({
    where: { id },
    select: { finalTotal: true, finalSent: true, finalFailed: true, finalSkipped: true },
  });
const statusOf = async (id: string) => (await composed(() => getBroadcast(id))).broadcast.status;

describe("a broadcast to an audience", () => {
  it("AC1: a draft sent to an audience of 250 writes 250 deliveries carrying its id, and when the worker is done the counts add up to 250", async () => {
    const channel = await blastChannel();
    const ids = await people(250);
    const id = await draft(channel.id);

    const sent = await send(id);
    expect(sent.audienceCount).toBe(250);
    expect(sent.broadcast.status).toBe("QUEUED");
    // One fan-out job, named by the broadcast, and no delivery yet.
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(1);
    expect(queues.broadcastFanOutQueue.add.mock.calls[0]).toMatchObject([
      "fan-out",
      { broadcastId: id },
      { jobId: fanOutJobId(id), delay: 0 },
    ]);
    expect(await deliveriesOf(id)).toEqual([]);

    expect(await fanOut(id)).toBe("finished");

    const rows = await deliveriesOf(id);
    expect(rows).toHaveLength(250);
    expect(new Set(rows.map((row) => row.userId))).toEqual(new Set(ids));
    expect(rows.every((row) => row.status === "QUEUED")).toBe(true);
    // Read by cursor, a page at a time, never by offset: null, then the last id of each page.
    expect(FIXTURE_PAGES_READ).toHaveLength(Math.ceil(250 / BROADCAST_PAGE_SIZE));
    expect(FIXTURE_PAGES_READ[0]).toBeNull();
    expect(FIXTURE_PAGES_READ.slice(1).every((cursor) => ids.includes(cursor!))).toBe(true);
    // While any is waiting the broadcast is not finished.
    expect(await statusOf(id)).toBe("SENDING");
    expect(await countsOf(id)).toEqual({
      total: 250,
      sent: 0,
      failed: 0,
      skipped: 0,
      pending: 250,
    });

    const held = jobs();
    expect(held).toHaveLength(250);
    // Behind every message somebody is waiting for, and never two in one instant.
    expect(held.every((job) => job.opts.priority === BROADCAST_DELIVERY_PRIORITY)).toBe(true);
    await work(held);

    expect(await countsOf(id)).toEqual({
      total: 250,
      sent: 250,
      failed: 0,
      skipped: 0,
      pending: 0,
    });
    expect(await statusOf(id)).toBe("SENT");
    expect(FIXTURE_BLAST_SENT).toHaveLength(250);
    expect(new Set(FIXTURE_BLAST_SENT.map((sent) => sent.message.to)).size).toBe(250);
    // The text as written, its line break kept, and nothing of it as markup.
    const first = FIXTURE_BLAST_SENT[0]!.message;
    expect(first).toMatchObject({ shape: "email", subject: "A notice" });
    expect(first.shape === "email" && first.html).toContain("We are moving.<br>See you there.");
  });

  it("tells the operator who sent it, once, with the counts, and that message is no delivery of the broadcast", async () => {
    const channel = await blastChannel();
    await people(3);
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    await work(jobs());

    const finished = await prisma.notificationDelivery.findMany({
      where: { eventKey: "broadcasts.finished" },
      select: { recipient: true, broadcastId: true, originType: true, originId: true },
    });
    const operator = await prisma.user.findUniqueOrThrow({ where: { id: operatorId } });
    expect(finished.length).toBeGreaterThan(0);
    for (const row of finished) {
      expect(row).toMatchObject({ broadcastId: null, originType: "broadcast", originId: id });
      expect([operator.email, operator.id]).toContain(row.recipient);
    }
    // Settled again, by a job run twice: nobody is told a second time.
    const before = finished.length;
    await work(jobs().slice(0, 3));
    expect(
      await prisma.notificationDelivery.count({ where: { eventKey: "broadcasts.finished" } }),
    ).toBe(before);
    expect(await countsOf(id)).toMatchObject({ total: 3, sent: 3 });
  });

  it("AC3: two sends at once, each having read the draft before either took it, queue it once and enqueue one fan-out", async () => {
    const channel = await blastChannel();
    await people(3);
    const id = await draft(channel.id);

    // Both sends read the draft and stop at the audience's count, which is
    // asked before the draft is taken. Neither has written when both are let go.
    let release!: () => void;
    FIXTURE_COUNT_HOLD.until = new Promise<void>((resolve) => (release = resolve));
    const bothArrived = new Promise<void>((resolve) => {
      FIXTURE_COUNT_HOLD.onArrive = () => {
        if (FIXTURE_COUNT_HOLD.arrived === 2) resolve();
      };
    });
    const racers = [send(id), send(id)].map((sending) =>
      sending.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    );
    await bothArrived;
    expect(await statusOf(id)).toBe("DRAFT");
    release();
    const outcomes = await Promise.all(racers);

    const won = outcomes.filter((outcome) => outcome.ok);
    const lost = outcomes.filter((outcome) => !outcome.ok);
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.ok === false && lost[0]!.error).toBeInstanceOf(ConflictError);
    expect(lost[0]!.ok === false && (lost[0]!.error as { messageKey?: string }).messageKey).toBe(
      "broadcast.not_a_draft",
    );
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(1);
    expect(await statusOf(id)).toBe("QUEUED");
    // The statement that decided it, asked again: it takes a draft and nothing else.
    expect(await queueDraftBroadcast(id, operatorId, new Date())).toBe(false);
    // And the fan-out, run twice as a queue may run it, writes one delivery a person.
    FIXTURE_COUNT_HOLD.until = null;
    await fanOut(id);
    await fanOut(id);
    expect(await deliveriesOf(id)).toHaveLength(3);
    expect(jobs()).toHaveLength(3);
  });

  it("🔴 F-238: a queue that refuses the fan-out job leaves a draft the operator is told about, not a broadcast that looks sent", async () => {
    const channel = await blastChannel();
    await people(2);
    const id = await draft(channel.id);

    queues.broadcastFanOutQueue.add.mockRejectedValueOnce(new Error("redis is down"));
    await expect(send(id)).rejects.toMatchObject({
      statusCode: 503,
      messageKey: "broadcast.queue_unavailable",
    });
    expect(await statusOf(id)).toBe("DRAFT");

    // Sent again once the queue is back: one job, one delivery a person.
    await send(id);
    expect(await statusOf(id)).toBe("QUEUED");
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(2);
    await fanOut(id);
    expect(await deliveriesOf(id)).toHaveLength(2);
  });

  it("AC4: a cancel during the fan-out stops it: no further delivery is enqueued or sent, the status is CANCELLED, and the counts say how many had gone", async () => {
    const channel = await blastChannel();
    await people(250);
    const id = await draft(channel.id);
    await send(id);

    const result = await fanOut(id, async (point, page) => {
      if (point !== "page_advanced" || page !== 1) return;
      // Thirty of the first page go, and then the operator stops it.
      await work(jobs().slice(0, 30));
      const cancelled = await composed(() => cancelBroadcast(id, operatorId));
      expect(cancelled).toMatchObject({ cancelled: true, stopped: BROADCAST_PAGE_SIZE - 30 });
    });

    expect(result).toBe("stopped");
    // No second page was written, and nothing of it enqueued.
    const rows = await deliveriesOf(id);
    expect(rows).toHaveLength(BROADCAST_PAGE_SIZE);
    expect(jobs()).toHaveLength(BROADCAST_PAGE_SIZE);
    expect(rows.filter((row) => row.status === "SENT")).toHaveLength(30);
    const stopped = rows.filter((row) => row.status === "SKIPPED");
    expect(stopped).toHaveLength(BROADCAST_PAGE_SIZE - 30);
    expect(stopped.every((row) => row.error === BROADCAST_CANCELLED_REASON)).toBe(true);

    // The seventy jobs still on the queue find their rows closed and send nothing.
    await work(jobs());
    expect(FIXTURE_BLAST_SENT).toHaveLength(30);
    expect(await statusOf(id)).toBe("CANCELLED");
    expect(await countsOf(id)).toEqual({
      total: 100,
      sent: 30,
      failed: 0,
      skipped: 70,
      pending: 0,
    });

    // Run again, as a retried job would be: it stays stopped.
    expect(await fanOut(id)).toBe("stopped");
    expect(await deliveriesOf(id)).toHaveLength(BROADCAST_PAGE_SIZE);
    // Asked again, the cancel answers it as it is and stops nothing.
    expect(await composed(() => cancelBroadcast(id, operatorId))).toMatchObject({
      cancelled: false,
      stopped: 0,
    });
  });

  it("AC5: class `marketing` skips a person without marketing consent, with that reason, and sends the one who has it its way out; class `service` sends to both", async () => {
    const channel = await blastChannel();
    const [consenting, silent] = await people(2);
    const consentingUser = await prisma.user.findUniqueOrThrow({ where: { id: consenting! } });
    await prisma.newsletterSubscriber.create({
      data: { email: consentingUser.email!, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });

    const marketing = await draft(channel.id, { class: "marketing" });
    await send(marketing);
    await fanOut(marketing);
    await work(jobs());

    const rows = await deliveriesOf(marketing);
    expect(rows.find((row) => row.userId === consenting)).toMatchObject({ status: "SENT" });
    expect(rows.find((row) => row.userId === silent)).toMatchObject({
      status: "SKIPPED",
      error: NO_MARKETING_CONSENT,
    });
    expect(await countsOf(marketing)).toEqual({
      total: 2,
      sent: 1,
      failed: 0,
      skipped: 1,
      pending: 0,
    });
    expect(await statusOf(marketing)).toBe("SENT");
    expect(FIXTURE_BLAST_SENT).toHaveLength(1);
    const message = FIXTURE_BLAST_SENT[0]!.message;
    expect(message.to).toBe(consentingUser.email);
    expect(message.shape === "email" && message.html).toMatch(/\/newsletter\/unsubscribe\//);

    FIXTURE_BLAST_SENT.length = 0;
    const service = await draft(channel.id, { class: "service" });
    await send(service);
    await fanOut(service);
    await work(jobs());
    expect(await countsOf(service)).toEqual({
      total: 2,
      sent: 2,
      failed: 0,
      skipped: 0,
      pending: 0,
    });
    // The operator's own "finished" message of the first broadcast went out in
    // this run too, through the same channel: it is not one of the two.
    const operator = await prisma.user.findUniqueOrThrow({ where: { id: operatorId } });
    const toPeople = FIXTURE_BLAST_SENT.filter(({ message: sent }) => sent.to !== operator.email);
    expect(toPeople).toHaveLength(2);
    // A service message carries no unsubscribe: nothing was asked.
    expect(
      toPeople.every(
        ({ message: sent }) => sent.shape === "email" && !/unsubscribe/i.test(sent.html),
      ),
    ).toBe(true);
  });

  it("a person who switched the class's group off on the channel's kind is skipped with their own reason, whatever the class", async () => {
    const channel = await blastChannel();
    const [quiet, other] = await people(2);
    await prisma.notificationPreference.create({
      data: { userId: quiet!, groupKey: "account_updates", channelKind: "email", enabled: false },
    });
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    await work(jobs());

    const rows = await deliveriesOf(id);
    expect(rows.find((row) => row.userId === quiet)).toMatchObject({
      status: "SKIPPED",
      error: "recipient switched off account_updates on email",
    });
    expect(rows.find((row) => row.userId === other)).toMatchObject({ status: "SENT" });
  });

  it("AC7: a person the channel cannot reach is skipped, not failed: no address of the kind, and no identity at a chat channel's provider", async () => {
    // An email channel, and an account that has only a phone number.
    const channel = await blastChannel();
    const [reachable] = await people(1);
    const phoneOnly = await prisma.user.create({ data: { phone: "+989120000001", locale: "en" } });
    FIXTURE_LISTS.get("everybody")!.push(phoneOnly.id);
    const email = await draft(channel.id);
    await send(email);
    await fanOut(email);
    await work(jobs());
    const emailRows = await deliveriesOf(email);
    expect(emailRows.find((row) => row.userId === phoneOnly.id)).toMatchObject({
      status: "SKIPPED",
      error: "no email address for the email kind",
    });
    expect(emailRows.find((row) => row.userId === reachable)).toMatchObject({ status: "SENT" });
    expect(await countsOf(email)).toMatchObject({ sent: 1, skipped: 1, failed: 0 });

    // A chat channel addressing one messenger: one person is known there, one is not.
    await setFeature("chat_notifications", true);
    const bot = await prisma.notificationChannel.create({
      data: {
        name: "Fixture bot",
        type: FIXTURE_CHAT_TYPE,
        config: { identityProvider: MESSENGER.key },
        isActive: true,
      },
    });
    const [known, unknown] = await people(2, "chatters");
    await prisma.externalIdentity.create({
      data: {
        userId: known!,
        provider: MESSENGER.key,
        subject: "subject-9",
        verifiedAt: new Date(),
      },
    });
    const { broadcast } = await composed(() =>
      createBroadcast(
        {
          title: "To the bot's people",
          channelId: bot.id,
          audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "chatters" } },
          class: "service",
          confirmService: true,
          content: { en: { text: "The bot has *news*." } },
        },
        operatorId,
      ),
    );
    await send(broadcast.id);
    await fanOut(broadcast.id);
    await work(jobs());

    const chatRows = await deliveriesOf(broadcast.id);
    expect(chatRows.find((row) => row.userId === unknown)).toMatchObject({
      status: "SKIPPED",
      error: NO_IDENTITY_ON_CHANNEL,
    });
    expect(chatRows.find((row) => row.userId === known)).toMatchObject({ status: "SENT" });
    // No attempt was made for the person passed over: nothing was tried.
    expect(
      await prisma.notificationAttempt.count({
        where: { delivery: { broadcastId: broadcast.id, userId: unknown! } },
      }),
    ).toBe(0);
    // Addressed to the subject, and the operator's asterisks are text, not bold.
    expect(FIXTURE_CHAT_SENT).toHaveLength(1);
    expect(FIXTURE_CHAT_SENT[0]!.message).toMatchObject({
      to: "subject-9",
      text: "The bot has \\*news\\*.",
    });
  });

  it("AC7: a send that fails finally is failed with the provider's class, and the failures read lists it by account and never by address", async () => {
    const channel = await blastChannel();
    const [gone, fine] = await people(2);
    const goneUser = await prisma.user.findUniqueOrThrow({ where: { id: gone! } });
    FIXTURE_BLAST_REFUSED.add(goneUser.email!);
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    await work(jobs());

    expect(await countsOf(id)).toEqual({ total: 2, sent: 1, failed: 1, skipped: 0, pending: 0 });
    // Finished: a failure is an end.
    expect(await statusOf(id)).toBe("SENT");
    const failures = await composed(() => listBroadcastDeliveries(id, {}));
    expect(failures.nextCursor).toBeNull();
    expect(failures.items).toHaveLength(1);
    expect(failures.items[0]).toMatchObject({
      userId: gone,
      status: "FAILED",
      failureClass: "terminal",
      reason: "the mailbox does not exist",
    });
    expect(JSON.stringify(failures)).not.toContain(goneUser.email);
    // The person it reached is in neither list.
    const skipped = await composed(() => listBroadcastDeliveries(id, { status: "SKIPPED" }));
    expect(skipped.items).toEqual([]);
    expect(fine).toBeDefined();
  });

  it("AC9: an audience key no composed module declares cannot be saved, and neither can parameters the audience refuses", async () => {
    const channel = await blastChannel();
    const attempt = (audience: { key: string; params?: Record<string, unknown> }) =>
      composed(() =>
        createBroadcast(
          {
            title: "To nobody",
            channelId: channel.id,
            audience,
            class: "service",
            confirmService: true,
            content: { en: { subject: "A notice", text: "Hello." } },
          },
          operatorId,
        ),
      ).then(
        () => null,
        (error: unknown) => error,
      );

    // The sample module declares this key, and the sample is not composed here.
    const unknown = await attempt({ key: "sample.nobody" });
    expect(unknown).toBeInstanceOf(ValidationError);
    expect((unknown as InstanceType<typeof ValidationError>).fields).toEqual({
      "audience.key": "broadcast.audience_unknown",
    });
    const badParams = await attempt({ key: FIXTURE_AUDIENCE_KEY, params: {} });
    expect((badParams as InstanceType<typeof ValidationError>).fields).toEqual({
      "audience.params.list": "broadcast.audience_params_invalid",
    });
    const extraParams = await attempt({ key: "all_users", params: { anything: 1 } });
    expect((extraParams as InstanceType<typeof ValidationError>).fields).toEqual({
      "audience.params.anything": "broadcast.audience_params_invalid",
    });
    expect(await prisma.broadcast.count()).toBe(0);
  });

  it.each<FanOutPoint>(["page_written", "page_enqueued", "page_advanced"])(
    "AC10: a worker killed in the middle of a fan-out (after %s of the second page) and restarted sends to nobody twice and misses nobody",
    async (killedAt) => {
      const channel = await blastChannel();
      const ids = await people(250);
      const id = await draft(channel.id);
      await send(id);

      await expect(
        fanOut(id, (point, page) => {
          if (point === killedAt && page === 2) throw new Error("the worker was killed");
        }),
      ).rejects.toThrow("the worker was killed");
      // The premise: it stopped in the middle, with the broadcast still being sent.
      expect(await statusOf(id)).toBe("SENDING");
      const before = await deliveriesOf(id);
      expect(before).toHaveLength(2 * BROADCAST_PAGE_SIZE);
      const cursorBefore = (await prisma.broadcast.findUniqueOrThrow({ where: { id } }))
        .fanOutCursor;
      FIXTURE_PAGES_READ.length = 0;

      expect(await fanOut(id)).toBe("finished");

      // It resumed at the page it had not finished, and did not start again.
      expect(FIXTURE_PAGES_READ[0]).toBe(cursorBefore);
      expect(cursorBefore).not.toBeNull();

      // One delivery per person and broadcast, and the rows the killed run wrote are the same rows.
      const rows = await deliveriesOf(id);
      expect(rows).toHaveLength(250);
      expect(new Set(rows.map((row) => row.userId))).toEqual(new Set(ids));
      expect(new Set(rows.map((row) => row.dedupeKey))).toEqual(
        new Set(ids.map((userId) => broadcastDedupeKey(id, userId))),
      );
      expect(before.every((old) => rows.some((row) => row.id === old.id))).toBe(true);

      // Nobody is missed: every waiting row has its job, under the id its key gives.
      const held = jobs();
      expect(new Set(held.map((job) => job.data.deliveryId))).toEqual(
        new Set(rows.map((row) => row.id)),
      );
      expect(new Set(held.map((job) => job.opts.jobId))).toEqual(
        new Set(rows.map((row) => deliveryJobIdFor(row.dedupeKey!))),
      );

      // Nobody is sent to twice: every job run, and the jobs of the first page run again.
      await work(held);
      await work(held.slice(0, BROADCAST_PAGE_SIZE));
      expect(FIXTURE_BLAST_SENT).toHaveLength(250);
      expect(new Set(FIXTURE_BLAST_SENT.map((sent) => sent.message.to)).size).toBe(250);
      expect(await countsOf(id)).toEqual({
        total: 250,
        sent: 250,
        failed: 0,
        skipped: 0,
        pending: 0,
      });
      expect(await statusOf(id)).toBe("SENT");
    },
  );

  it("paces the deliveries it enqueues at the channel's rate, and a restart continues the schedule instead of starting a second one", async () => {
    // The fixture's email provider allows 100 000 a second: one every 0.01 ms rounds up to 1 ms.
    const channel = await blastChannel();
    await people(150);
    const id = await draft(channel.id);
    await send(id);
    // The clock is held still. A delay is counted from the moment its job is
    // added, and where adding one takes longer than the millisecond between two
    // slots, delays read against a moving clock fall while the schedule rises:
    // the runner of !326 read them so. What is held is the schedule.
    const clock = new Date();
    const now = () => clock;
    await expect(
      composed(() =>
        runBroadcastFanOut(id, {
          now,
          at: (point, page) => {
            if (point === "page_advanced" && page === 1) throw new Error("the worker was killed");
          },
        }),
      ),
    ).rejects.toThrow();
    const pacedUntil = (await prisma.broadcast.findUniqueOrThrow({ where: { id } })).pacedUntil;
    expect(pacedUntil).not.toBeNull();
    await composed(() => runBroadcastFanOut(id, { now }));

    const delays = jobs().map((job) => job.opts.delay ?? 0);
    expect(delays).toHaveLength(150);
    // Within a page each is later than the one before it.
    const firstPage = delays.slice(0, BROADCAST_PAGE_SIZE);
    expect(firstPage.every((delay, i) => i === 0 || delay >= firstPage[i - 1]!)).toBe(true);
    expect(firstPage.at(-1)! - firstPage[0]!).toBeGreaterThanOrEqual(BROADCAST_PAGE_SIZE - 2);
    // And the time the schedule reached is kept, and moved on by the second page.
    const after = (await prisma.broadcast.findUniqueOrThrow({ where: { id } })).pacedUntil;
    expect(after!.getTime()).toBeGreaterThanOrEqual(pacedUntil!.getTime() + 50);
  });

  it("AC2: a preview is exactly one message, to the operator, marked as a test, and no delivery carries the broadcast's id", async () => {
    const channel = await blastChannel();
    await people(5);
    const id = await draft(channel.id);

    const result = await composed(() => previewBroadcast(id, operatorId));

    const operator = await prisma.user.findUniqueOrThrow({ where: { id: operatorId } });
    expect(result.preview).toEqual({
      status: "QUEUED",
      channelKind: "email",
      locale: "en",
      destination: operator.email,
    });
    // Not metered: the count, and no price.
    expect(result.estimate).toEqual({
      recipients: 5,
      metered: false,
      unitCostMinor: null,
      unitKind: null,
      currencyCode: null,
      unitsPerMessage: null,
      costMinor: null,
    });
    expect(jobs()).toHaveLength(1);
    await work(jobs());
    expect(FIXTURE_BLAST_SENT).toHaveLength(1);
    expect(FIXTURE_BLAST_SENT[0]!.message.to).toBe(operator.email);
    const all = await prisma.notificationDelivery.findMany({
      select: { broadcastId: true, isTest: true, userId: true, status: true },
    });
    expect(all).toEqual([{ broadcastId: null, isTest: true, userId: operatorId, status: "SENT" }]);
    expect(await countsOf(id)).toEqual({ total: 0, sent: 0, failed: 0, skipped: 0, pending: 0 });
    expect(await statusOf(id)).toBe("DRAFT");
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
  });

  it("a metered channel's preview carries the estimate: the audience's count times the price the channel states for one unit", async () => {
    await setFeature("sms_notifications", true);
    const gateway = await prisma.notificationChannel.create({
      data: {
        name: "Gateway",
        type: "SMS_TWILIO",
        isActive: true,
        config: { pricePerMessageMinor: 7, currencyCode: "EUR" },
      },
    });
    await prisma.user.update({
      where: { id: operatorId },
      data: { phone: "+393401234567", phoneVerifiedAt: new Date() },
    });
    await people(5);
    const { broadcast } = await composed(() =>
      createBroadcast(
        {
          title: "By text",
          channelId: gateway.id,
          audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "everybody" } },
          class: "service",
          confirmService: true,
          content: { en: { text: "We are moving." } },
        },
        operatorId,
      ),
    );

    const { estimate, preview } = await composed(() => previewBroadcast(broadcast.id, operatorId));

    expect(estimate).toEqual({
      recipients: 5,
      metered: true,
      unitCostMinor: 7,
      unitKind: "segments",
      currencyCode: "EUR",
      // A short text through the service copy: one part.
      unitsPerMessage: 1,
      costMinor: 35,
    });
    expect(preview).toMatchObject({ status: "QUEUED", destination: "+393401234567" });

    // A gateway that states no price is not priced, which is not zero.
    await prisma.notificationChannel.update({ where: { id: gateway.id }, data: { config: {} } });
    const unpriced = await composed(() => previewBroadcast(broadcast.id, operatorId));
    expect(unpriced.estimate).toMatchObject({ recipients: 5, metered: true, costMinor: null });

    // Sending through a metered kind is refused while the kill switch is thrown.
    await prisma.setting.upsert({
      where: { key: "notifications_metered_kill_switch" },
      update: { value: true },
      create: {
        key: "notifications_metered_kill_switch",
        group: "notifications",
        label: "Kill switch",
        type: "BOOLEAN",
        value: true,
      },
    });
    const refused = await send(broadcast.id).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as { messageKey?: string }).messageKey).toBe("broadcast.kill_switch");
    expect(await statusOf(broadcast.id)).toBe("DRAFT");
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
  });

  it("#1385: the estimate counts the parts the default locale's text is sent as, the one the preview sends, and multiplies the price by them", async () => {
    await setFeature("sms_notifications", true);
    const gateway = await prisma.notificationChannel.create({
      data: {
        name: "Gateway",
        type: "SMS_TWILIO",
        isActive: true,
        config: { pricePerMessageMinor: 7, currencyCode: "EUR" },
      },
    });
    await prisma.user.update({
      where: { id: operatorId },
      data: { phone: "+393401234567", phoneVerifiedAt: new Date() },
    });
    await people(5);
    const previewed = async (messageClass: "service" | "marketing", text: string) => {
      queues.notificationDeliveryQueue.add.mockClear();
      const { broadcast } = await composed(() =>
        createBroadcast(
          {
            title: `By text, ${messageClass}`,
            channelId: gateway.id,
            audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "everybody" } },
            class: messageClass,
            confirmService: true,
            content: { en: { text }, fa: { text: "کوتاه" } },
          },
          operatorId,
        ),
      );
      const { estimate, preview } = await composed(() =>
        previewBroadcast(broadcast.id, operatorId),
      );
      expect(preview, JSON.stringify(preview)).toMatchObject({ status: "QUEUED" });
      const [job] = jobs();
      const sent = job!.data.rendered.text;
      if (sent?.shape !== "text") throw new Error("the preview sent no text");
      return { estimate, sent: sent.text };
    };

    // A Persian text is UCS-2: a hundred letters are more than one part of 70.
    const persian = await previewed("service", "س".repeat(100));
    expect(persian.estimate.unitsPerMessage).toBe(smsPartsFor(persian.sent));
    expect(persian.estimate.unitsPerMessage).toBeGreaterThanOrEqual(2);
    expect(persian.estimate.costMinor).toBe(7 * persian.estimate.unitsPerMessage! * 5);

    // A marketing text carries the opt-out link, which is counted with it.
    const marketing = await previewed("marketing", "a".repeat(120));
    // The way out is the consent record's own (F-541), the same kind recipients get.
    expect(marketing.sent).toContain("/newsletter/unsubscribe/");
    expect(marketing.estimate.unitsPerMessage).toBe(smsPartsFor(marketing.sent));
    expect(marketing.estimate.unitsPerMessage).toBeGreaterThanOrEqual(2);
    expect(marketing.estimate).toMatchObject({
      unitKind: "segments",
      costMinor: 7 * marketing.estimate.unitsPerMessage! * 5,
    });
  });

  it("an audience of nobody finishes at once, with every count at zero", async () => {
    const channel = await blastChannel();
    FIXTURE_LISTS.set("everybody", []);
    const id = await draft(channel.id);
    await send(id);
    expect(await fanOut(id)).toBe("finished");
    expect(await statusOf(id)).toBe("SENT");
    expect(await countsOf(id)).toEqual({ total: 0, sent: 0, failed: 0, skipped: 0, pending: 0 });
  });

  it("a fan-out whose audience is no longer composed fails the broadcast and says why", async () => {
    const channel = await blastChannel();
    await people(2);
    const id = await draft(channel.id);
    await send(id);
    // The same database, met by an instance that does not compose the fixture.
    const without = composeUnits(selectModules([...MODULES.modules]).units);
    expect(await runInComposition(without, () => runBroadcastFanOut(id))).toBe("failed");
    const row = await prisma.broadcast.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("FAILED");
    expect(row.failure).toContain(FIXTURE_AUDIENCE_KEY);
    expect(await deliveriesOf(id)).toEqual([]);
  });
});

describe("the kernel's audiences leave out the accounts that hold a role (review Q7)", () => {
  /**
   * Every way an account is or is not staff, beside the operator `beforeEach`
   * makes (role ADMIN): a customer, a demoted operator who keeps a live
   * assignment (#817), one whose assignment has lapsed, and a customer whose
   * account is disabled.
   */
  async function accounts() {
    const stamp = `${process.pid}-${++n}`;
    const make = (name: string, data: Record<string, unknown> = {}) =>
      prisma.user.create({
        data: { email: `${name}-${stamp}@example.test`, locale: "en", ...data },
      });
    const role = await prisma.role.create({ data: { key: `q7_${stamp}`, name: "Q7", level: 10 } });
    const customer = await make("customer");
    const otherCustomer = await make("other-customer");
    const demoted = await make("demoted");
    await prisma.roleAssignment.create({ data: { userId: demoted.id, roleId: role.id } });
    const lapsed = await make("lapsed");
    await prisma.roleAssignment.create({
      data: { userId: lapsed.id, roleId: role.id, expiresAt: new Date(Date.now() - 86_400_000) },
    });
    const disabled = await make("disabled", { status: "DISABLED" });
    return { customer, otherCustomer, demoted, lapsed, disabled };
  }

  /** Every id an audience's pages answer, read a page of one at a time to the end. */
  async function paged<P>(
    audience: {
      page: (
        params: P,
        cursor: string | null,
        limit: number,
      ) => Promise<{ userIds: readonly string[]; cursor: string | null }>;
    },
    params: P,
  ): Promise<string[]> {
    const out: string[] = [];
    let cursor: string | null = null;
    do {
      const read = await audience.page(params, cursor, 1);
      out.push(...read.userIds);
      cursor = read.cursor;
    } while (cursor !== null);
    return out;
  }

  it("`all_users` is the active customers: its count, its pages, the preview's estimate and the deliveries agree, and no operator's account is among them", async () => {
    const { customer, otherCustomer } = await accounts();
    const expected = [customer.id, otherCustomer.id].sort();

    expect(await composed(() => ALL_USERS_AUDIENCE.count({}))).toBe(2);
    expect((await composed(() => paged(ALL_USERS_AUDIENCE, {}))).sort()).toEqual(expected);

    const channel = await blastChannel();
    const { broadcast } = await composed(() =>
      createBroadcast(
        {
          title: "To everybody",
          channelId: channel.id,
          audience: { key: "all_users", params: {} },
          class: "service",
          confirmService: true,
          content: { en: { subject: "A notice", text: "We are moving." } },
        },
        operatorId,
      ),
    );
    const { estimate } = await composed(() => previewBroadcast(broadcast.id, operatorId));
    expect(estimate.recipients).toBe(2);
    expect((await send(broadcast.id)).audienceCount).toBe(2);
    expect(await fanOut(broadcast.id)).toBe("finished");
    expect((await deliveriesOf(broadcast.id)).map((row) => row.userId).sort()).toEqual(expected);
  });

  it("`with_identity` narrows `all_users` and never widens it: an operator known at the provider is not in it, a customer known there is", async () => {
    const { customer, demoted } = await accounts();
    const known = (userId: string, subject: string) =>
      prisma.externalIdentity.create({
        data: { userId, provider: MESSENGER.key, subject, verifiedAt: new Date() },
      });
    await known(customer.id, "q7-customer");
    await known(demoted.id, "q7-demoted");
    await known(operatorId, "q7-operator");

    const params = { provider: MESSENGER.key };
    expect(await composed(() => WITH_IDENTITY_AUDIENCE.count(params))).toBe(1);
    expect(await composed(() => paged(WITH_IDENTITY_AUDIENCE, params))).toEqual([customer.id]);
  });

  it("the audiences' predicate answers what `holdsARole` answers, account by account", async () => {
    const all = await accounts();
    const operator = await prisma.user.findUniqueOrThrow({ where: { id: operatorId } });
    const cases = [
      operator,
      all.customer,
      all.otherCustomer,
      all.demoted,
      all.lapsed,
      all.disabled,
    ];
    const answers = await Promise.all(
      cases.map(async (account) => ({
        email: account.email,
        holdsARole: await holdsARole(prisma, [account]),
        leftOut: (await prisma.user.count({ where: { id: account.id, ...holdsNoRole() } })) === 0,
      })),
    );
    for (const answer of answers) expect(answer.leftOut, answer.email!).toBe(answer.holdsARole);
    // And the cases are not one-sided: both answers occur.
    expect(answers.filter((answer) => answer.holdsARole)).toHaveLength(3);
  });
});

describe("a broadcast keeps the counts it ended with on its own row (review Q8)", () => {
  /** The delivery log's retention, as it purges: every delivery of the broadcast, gone. */
  const purge = (id: string) =>
    prisma.notificationDelivery.deleteMany({ where: { broadcastId: id } });
  const listed = async (id: string) =>
    (await composed(() => listBroadcasts({}, "en"))).broadcasts.find((row) => row.id === id)!
      .counts;

  it("a finished broadcast's counts are kept when it finishes, and read back from its row, by GET and by the list, after its deliveries are purged", async () => {
    const channel = await blastChannel();
    const [, unreachable] = await people(3);
    // One of the three has no address of the kind: skipped, and counted so.
    await prisma.user.update({
      where: { id: unreachable! },
      data: { email: null, phone: "+989120000002" },
    });
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);

    // Being sent: the deliveries' counts as they stand, and nothing kept.
    expect(await finalOf(id)).toBe(false);
    expect(await keptOn(id)).toEqual({
      finalTotal: null,
      finalSent: null,
      finalFailed: null,
      finalSkipped: null,
    });

    await work(jobs());
    expect(await statusOf(id)).toBe("SENT");
    expect(await keptOn(id)).toEqual({
      finalTotal: 3,
      finalSent: 2,
      finalFailed: 0,
      finalSkipped: 1,
    });
    const ended = { total: 3, sent: 2, failed: 0, skipped: 1, pending: 0, final: true };
    expect((await composed(() => getBroadcast(id))).broadcast.counts).toEqual(ended);

    expect((await purge(id)).count).toBe(3);
    expect((await composed(() => getBroadcast(id))).broadcast.counts).toEqual(ended);
    expect(await listed(id)).toEqual(ended);
  });

  it("a cancelled broadcast's counts are kept at the cancel, take in a message that went across it, and survive the purge", async () => {
    const channel = await blastChannel();
    await people(5);
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    await work(jobs().slice(0, 2));
    await composed(() => cancelBroadcast(id, operatorId));

    // Kept in the cancel's transaction: two went, three were stopped.
    expect(await keptOn(id)).toEqual({
      finalTotal: 5,
      finalSent: 2,
      finalFailed: 0,
      finalSkipped: 3,
    });
    // The stopped jobs find their rows closed and take nothing again.
    await work(jobs().slice(2));
    expect(await countsOf(id)).toEqual({ total: 5, sent: 2, failed: 0, skipped: 3, pending: 0 });

    // One of the three was in a provider's hands at the cancel: its worker
    // marks it sent after the cancel closed it, and settles naming it.
    const across = (await deliveriesOf(id)).find((row) => row.status === "SKIPPED")!;
    await prisma.notificationDelivery.update({
      where: { id: across.id },
      data: { status: "SENT" },
    });
    expect(await composed(() => settleBroadcast(id, new Date(), across.id))).toBe(false);
    expect(await keptOn(id)).toEqual({
      finalTotal: 5,
      finalSent: 3,
      finalFailed: 0,
      finalSkipped: 2,
    });

    // Once the purge has begun, nothing is counted again over what was kept.
    const survivor = (await deliveriesOf(id)).find((row) => row.status === "SENT")!;
    await prisma.notificationDelivery.deleteMany({
      where: { broadcastId: id, id: { not: survivor.id } },
    });
    await composed(() => settleBroadcast(id, new Date(), survivor.id));
    expect(await keptOn(id)).toEqual({
      finalTotal: 5,
      finalSent: 3,
      finalFailed: 0,
      finalSkipped: 2,
    });

    await purge(id);
    expect((await composed(() => getBroadcast(id))).broadcast.counts).toEqual({
      total: 5,
      sent: 3,
      failed: 0,
      skipped: 2,
      pending: 0,
      final: true,
    });
  });

  it("a message the delivery worker is sending when the broadcast is cancelled is counted as sent in the kept counts, by that worker's own settle", async () => {
    const channel = await blastChannel();
    await people(3);
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    const [first, ...rest] = jobs();

    // The operator cancels while the first message is in the provider's hands.
    FIXTURE_BLAST_DURING_SEND.run = async () => {
      FIXTURE_BLAST_DURING_SEND.run = null;
      await composed(() => cancelBroadcast(id, operatorId));
      expect(await keptOn(id)).toEqual({
        finalTotal: 3,
        finalSent: 0,
        finalFailed: 0,
        finalSkipped: 3,
      });
    };
    await work([first!]);
    expect(FIXTURE_BLAST_SENT).toHaveLength(1);
    expect(await statusOf(id)).toBe("CANCELLED");
    expect(await keptOn(id)).toEqual({
      finalTotal: 3,
      finalSent: 1,
      finalFailed: 0,
      finalSkipped: 2,
    });

    await work(rest);
    expect(FIXTURE_BLAST_SENT).toHaveLength(1);
    expect(await keptOn(id)).toEqual({
      finalTotal: 3,
      finalSent: 1,
      finalFailed: 0,
      finalSkipped: 2,
    });
  });

  it("a failed broadcast keeps its counts only when the last delivery it had enqueued has settled", async () => {
    const channel = await blastChannel();
    await people(3);
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    expect(await failBroadcast(id, "the job failed eight times", new Date())).toBe(true);

    // Three still waiting: nothing kept, and the read is the deliveries'.
    expect((await keptOn(id)).finalTotal).toBeNull();
    expect(await finalOf(id)).toBe(false);
    await work(jobs().slice(0, 2));
    expect((await keptOn(id)).finalTotal).toBeNull();

    await work(jobs().slice(2));
    expect(await statusOf(id)).toBe("FAILED");
    expect(await keptOn(id)).toEqual({
      finalTotal: 3,
      finalSent: 3,
      finalFailed: 0,
      finalSkipped: 0,
    });
    await purge(id);
    expect(await finalOf(id)).toBe(true);
    expect(await countsOf(id)).toEqual({ total: 3, sent: 3, failed: 0, skipped: 0, pending: 0 });
  });

  it("a failed broadcast with nothing waiting keeps its counts at the failure", async () => {
    const channel = await blastChannel();
    await people(2);
    const id = await draft(channel.id);
    await send(id);
    const without = composeUnits(selectModules([...MODULES.modules]).units);
    expect(await runInComposition(without, () => runBroadcastFanOut(id))).toBe("failed");
    expect(await keptOn(id)).toEqual({
      finalTotal: 0,
      finalSent: 0,
      finalFailed: 0,
      finalSkipped: 0,
    });
    expect(await finalOf(id)).toBe(true);
  });
});

describe("round 2 — F-539 a fan-out that gave up, F-541 the preview's way out", () => {
  it("🔴 F-539: the sender is told, and what the broadcast had queued can still be cancelled", async () => {
    const channel = await blastChannel();
    await people(2);
    const id = await draft(channel.id);
    await send(id);
    await fanOut(id);
    expect(jobs()).toHaveLength(2);
    await prisma.broadcast.update({ where: { id }, data: { sentById: operatorId } });

    await onBroadcastFanOutFailed(
      { id: "job-1", data: { broadcastId: id }, attemptsMade: 8, opts: { attempts: 8 } } as never,
      new Error("the page could not be read"),
    );

    expect(await statusOf(id)).toBe("FAILED");
    const told = await prisma.notificationDelivery.findMany({
      where: { eventKey: "broadcasts.failed" },
      select: { recipient: true, originId: true, channelKind: true },
    });
    const operator = await prisma.user.findUniqueOrThrow({ where: { id: operatorId } });
    // The operator alone, by email and in their inbox.
    expect(told.map((row) => row.channelKind).sort()).toEqual(["email", "inbox"]);
    expect(told.find((row) => row.channelKind === "email")!.recipient).toBe(operator.email);
    expect(told.every((row) => row.originId === id)).toBe(true);

    const cancelled = await composed(() => cancelBroadcast(id, operatorId));
    expect(cancelled).toMatchObject({ cancelled: true, stopped: 2 });
    expect(await statusOf(id)).toBe("CANCELLED");
    const rows = await deliveriesOf(id);
    expect(rows.every((row) => row.status === "SKIPPED")).toBe(true);
  });

  it("F-539: an attempt that is not the last tells nobody and fails nothing", async () => {
    const channel = await blastChannel();
    await people(1);
    const id = await draft(channel.id);
    await send(id);
    await onBroadcastFanOutFailed(
      { id: "job-1", data: { broadcastId: id }, attemptsMade: 2, opts: { attempts: 8 } } as never,
      new Error("again"),
    );
    expect(await statusOf(id)).toBe("QUEUED");
    expect(
      await prisma.notificationDelivery.count({ where: { eventKey: "broadcasts.failed" } }),
    ).toBe(0);
  });

  it("🔴 F-541: a marketing preview carries the way out of the kind recipients get, not the operator's account link", async () => {
    const channel = await blastChannel();
    await people(1);
    const id = await draft(channel.id, { class: "marketing" });

    await composed(() => previewBroadcast(id, operatorId));
    await work(jobs());

    const message = FIXTURE_BLAST_SENT[0]!.message;
    const html = message.shape === "email" ? message.html : "";
    expect(html).toMatch(/\/newsletter\/unsubscribe\//);
    expect(html).not.toContain("/notifications/opt-out/");
  });
});
