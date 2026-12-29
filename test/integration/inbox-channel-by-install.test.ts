import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const { syncReference } = await import("../helpers/reference.js");
const { mintStepUpToken } = await import("../../src/services/security/step-up.service.js");
const { inboxNotificationChannel, NOTIFICATION_REFERENCE_DATA } =
  await import("../../src/services/notifications/reference-data.js");
const { runBroadcastFanOut } =
  await import("../../src/services/notifications/broadcasts/fan-out.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");

/**
 * The inbox on an instance nobody gave a credential to (#210).
 *
 * `POST /admin/notifications/channels` refused the type its own provider list
 * offered, and no install made a channel of it, so a message routed to the
 * inbox was recorded as skipped and a broadcast could not be drafted before
 * somebody supplied a mail relay or a text gateway.
 */
let app: FastifyInstance;
beforeAll(async () => {
  vi.stubEnv("SMTP_HOST", "");
  app = await buildApp();
  await app.ready();
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const call = (method: "GET" | "POST" | "PATCH", url: string, cookie: string, payload?: object) =>
  app.inject({
    method,
    url,
    headers: { cookie, "idempotency-key": `inbox-${process.pid}-${Date.now()}-${Math.random()}` },
    ...(payload ? { payload } : {}),
  });

const CHANNELS = "/admin/notifications/channels";
const inboxChannels = () => prisma.notificationChannel.findMany({ where: { type: "INBOX" } });

describe("#210: a fresh install with no outside credentials", () => {
  it("drafts a broadcast to the inbox, sends it, and it is in the customer's inbox", async () => {
    await syncReference(...NOTIFICATION_REFERENCE_DATA);
    const operator = await asAdminWithCapability(app, [
      "broadcasts:manage",
      "notifications:manage",
    ]);
    const stepUp = await mintStepUpToken(app, operator.id);
    const cookie = `${operator.cookie}; step_up=${stepUp.token}`;
    const customer = await prisma.user.create({
      data: { email: "customer@example.test", locale: "en" },
    });

    const listed = (await call("GET", CHANNELS, cookie)).json<{
      channels: { id: string; type: string; isActive: boolean }[];
    }>().channels;
    expect(listed).toEqual([expect.objectContaining({ type: "INBOX", isActive: true })]);

    const drafted = await call("POST", "/admin/broadcasts", cookie, {
      title: "Moving",
      channelId: listed[0]!.id,
      audience: { key: "all_users", params: {} },
      class: "service",
      confirmService: true,
      content: { en: { subject: "We are moving", text: "See you at the new shop." } },
    });
    expect(drafted.statusCode, drafted.body).toBe(201);
    const { id } = drafted.json<{ broadcast: { id: string } }>().broadcast;
    const sent = await call("POST", `/admin/broadcasts/${id}/send`, cookie, {});
    expect(sent.statusCode, sent.body).toBeLessThan(300);

    expect(await runBroadcastFanOut(id)).toBe("finished");
    for (const [, data] of queues.notificationDeliveryQueue.add.mock.calls as [
      string,
      NotificationDeliveryJobData,
    ][]) {
      await processNotificationDelivery({
        data,
        opts: { attempts: 1 },
        attemptsMade: 0,
      } as unknown as Job<NotificationDeliveryJobData>);
    }

    expect(await prisma.userNotification.findMany({ where: { userId: customer.id } })).toEqual([
      expect.objectContaining({
        title: "We are moving",
        body: expect.stringContaining("See you at the new shop.") as string,
      }),
    ]);
  });
});

describe("#210: POST /admin/notifications/channels", () => {
  it("creates and edits a channel of the inbox, which has nothing to configure", async () => {
    const { cookie } = await asAdminWithCapability(app, ["notifications:manage"]);
    const created = await call("POST", CHANNELS, cookie, {
      name: "Inbox",
      type: "INBOX",
      config: {},
    });
    expect(created.statusCode, created.body).toBe(201);
    const [row] = await inboxChannels();
    expect(row).toMatchObject({ name: "Inbox", isActive: true, config: {} });

    const edited = await call("PATCH", `${CHANNELS}/${row!.id}`, cookie, {
      name: "People's inbox",
      config: {},
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((await inboxChannels())[0]!.name).toBe("People's inbox");
  });

  it("still refuses a type no unit declares", async () => {
    const { cookie } = await asAdminWithCapability(app, ["notifications:manage"]);
    const refused = await call("POST", CHANNELS, cookie, {
      name: "Pigeon",
      type: "PIGEON",
      config: {},
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.key).toBe("notification.channel_type_unregistered");
  });
});

describe("#210: the install's inbox channel is the operator's afterwards", () => {
  it("one they deleted, renamed or switched off is not made again or switched on", async () => {
    await syncReference(inboxNotificationChannel);
    const [made] = await inboxChannels();
    await prisma.notificationChannel.update({ where: { id: made!.id }, data: { isActive: false } });
    await syncReference(inboxNotificationChannel);
    expect(await inboxChannels()).toEqual([expect.objectContaining({ isActive: false })]);

    await prisma.notificationChannel.update({ where: { id: made!.id }, data: { name: "Ours" } });
    await syncReference(inboxNotificationChannel);
    expect(await inboxChannels()).toHaveLength(1);

    await prisma.notificationChannel.deleteMany();
    await syncReference(inboxNotificationChannel);
    expect(await inboxChannels()).toEqual([]);
  });

  it("an instance that already has an inbox channel gets no second one", async () => {
    await prisma.notificationChannel.create({
      data: { name: "By hand", type: "INBOX", config: {}, isActive: false },
    });
    await syncReference(inboxNotificationChannel);
    expect(await inboxChannels()).toHaveLength(1);
  });
});

describe("#210: an upgrade sends nothing new by itself", () => {
  const upgrade = () =>
    prisma.$executeRawUnsafe(
      readFileSync(
        "prisma/migrations/20270219090100_inbox_channel_off_on_upgrade/migration.sql",
        "utf8",
      ),
    );

  it("a new database gets nothing from the migration, and its install switches the inbox on", async () => {
    // The reset syncs the units of measure, so it leaves a ledger a new database has not got.
    // The whole of it on an empty database is `cli.test.ts`.
    await prisma.referenceDataLedger.deleteMany();
    await upgrade();
    expect(await inboxChannels()).toEqual([]);
    await syncReference(inboxNotificationChannel);
    expect(await inboxChannels()).toEqual([expect.objectContaining({ isActive: true })]);
  });

  it("a running instance has the channel switched off, and every later sync leaves it so", async () => {
    const before = NOTIFICATION_REFERENCE_DATA.filter((d) => d !== inboxNotificationChannel);
    await syncReference(...before);
    await upgrade();
    for (let run = 0; run < 2; run += 1) {
      await syncReference(...NOTIFICATION_REFERENCE_DATA);
      expect(await inboxChannels()).toEqual([
        expect.objectContaining({ name: "In-app inbox", isActive: false }),
      ]);
    }

    // What an operator switches on stays on.
    await prisma.notificationChannel.updateMany({ data: { isActive: true } });
    await syncReference(...NOTIFICATION_REFERENCE_DATA);
    expect(await inboxChannels()).toEqual([expect.objectContaining({ isActive: true })]);
  });

  it("a running instance with a channel of its own keeps that one only", async () => {
    await syncReference(...NOTIFICATION_REFERENCE_DATA);
    await prisma.notificationChannel.updateMany({ data: { name: "Ours" } });
    await upgrade();
    expect(await inboxChannels()).toEqual([
      expect.objectContaining({ name: "Ours", isActive: true }),
    ]);
  });
});
