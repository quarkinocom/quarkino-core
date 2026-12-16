import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { asDeveloper } = await import("../helpers/actors.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { channelIsAvailable } =
  await import("../../src/services/notifications/channel-health.service.js");
const { getNotificationLimits } = await import("../../src/services/notifications/limits.js");
const { forgetChannelSlotsForTests } =
  await import("../../src/services/notifications/channel-rate.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");
const { logger } = await import("../../src/lib/logger.js");
const { setChatBotTransportForTests } = await import("../../src/services/chat-bots/transport.js");
const { chatBotApi } = await import("../../src/services/chat-bots/api.js");
const { chatGreeterModule, GREETER_PINGED } =
  await import("../fixtures/modules/chat-greeter/module.js");
const { ANSWERS, FIXTURE_TOKEN, recordedApi } = await import("../fixtures/chat-bots/recorded.js");

/**
 * A notification sent through a messenger's bot (M81 T81.16 AC1, AC3, AC4,
 * AC10), for each dialect, against recorded answers. The operator's part goes
 * through the back office's routes; the send is `notify()` and the delivery
 * worker's own function, as `chat-channel.test.ts` runs the fixture provider.
 */
const MODULES = ["wallet", "payments", "chat_bots", chatGreeterModule] as const;
const WITH = composeUnits(selectModules([...MODULES]).units);
const api = recordedApi();

let app: FastifyInstance;
let operator: { cookie: string };

beforeAll(async () => {
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
}, 60_000);
afterAll(async () => {
  setChatBotTransportForTests(null);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  api.reset();
  setChatBotTransportForTests(api.transport);
  await syncReferenceData(prisma, {
    modules: [...MODULES],
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  await setFeature("chat_notifications", true);
  await setFeature("chat_bots", true);
  operator = await asDeveloper(app);
});

const admin = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  app.inject({
    method,
    url,
    headers: { cookie: operator.cookie },
    ...(payload ? { payload } : {}),
  });

async function botChannel(dialect: "telegram" | "bale", name = `${dialect} bot`) {
  const res = await admin("POST", "/admin/notifications/channels", {
    name,
    type: "CHAT_BOT_API",
    config: { dialect, token: FIXTURE_TOKEN },
  });
  expect(res.statusCode, res.body).toBe(201);
  const channel = res.json() as { id: string; kind: string; config: Record<string, unknown> };
  const routed = await admin(
    "PATCH",
    `/admin/notifications/events/${GREETER_PINGED}/channels/chat`,
    {
      audience: "USER",
      isEnabled: true,
      channelId: channel.id,
    },
  );
  expect(routed.statusCode, routed.body).toBe(200);
  return channel;
}

let n = 0;
async function person(provider: string, subject: string) {
  const user = await prisma.user.create({
    data: { email: `bot-${process.pid}-${++n}@example.test`, locale: "en" },
  });
  await prisma.externalIdentity.create({
    data: { userId: user.id, provider, subject, verifiedAt: new Date() },
  });
  return user;
}

function jobs(extra: Partial<Job<NotificationDeliveryJobData>> = {}) {
  return queues.notificationDeliveryQueue.add.mock.calls.map(
    ([, data]) =>
      ({
        data,
        opts: { attempts: 3 },
        attemptsMade: 0,
        ...extra,
      }) as unknown as Job<NotificationDeliveryJobData>,
  );
}

const tell = (email: string) =>
  runInComposition(WITH, () => notify(GREETER_PINGED, { what: "1.5 release" }, { user: email }));
const run = (job: Job<NotificationDeliveryJobData>, token?: string) =>
  runInComposition(WITH, () => processNotificationDelivery(job, token));

const attempts = () =>
  prisma.notificationAttempt.findMany({
    orderBy: { createdAt: "asc" },
    select: { outcome: true, failureClass: true, error: true },
  });
const delivery = () =>
  prisma.notificationDelivery.findFirstOrThrow({ select: { status: true, error: true } });
const identity = (provider: string, subject: string) =>
  prisma.externalIdentity.findUniqueOrThrow({
    where: { provider_subject: { provider, subject } },
    select: { unreachableAt: true },
  });

describe.each(["telegram", "bale"] as const)("a notification through a %s bot", (dialect) => {
  const host = dialect === "telegram" ? "https://api.telegram.org" : "https://tapi.bale.ai";

  it("AC1: one sendMessage is made to the recipient's subject with the rendered text, in the messenger's own markup", async () => {
    const channel = await botChannel(dialect);
    expect(channel.kind).toBe("chat");
    const user = await person(dialect, "5001");

    expect(await tell(user.email!)).toMatchObject({ accepted: 1, skipped: [] });
    for (const job of jobs()) await run(job);

    expect(api.requests).toHaveLength(1);
    const [sent] = api.requests;
    expect(sent).toMatchObject({ host, token: FIXTURE_TOKEN, method: "sendMessage" });
    // Telegram is told how to read it and has its dot escaped; Bale takes no
    // parse_mode and no backslash.
    expect(sent!.params).toEqual(
      dialect === "telegram"
        ? { chat_id: "5001", text: "*Pinged* about 1\\.5 release\\.", parse_mode: "MarkdownV2" }
        : { chat_id: "5001", text: "*Pinged* about 1.5 release." },
    );
    expect(await attempts()).toEqual([{ outcome: "OK", failureClass: null, error: null }]);
    expect(await delivery()).toMatchObject({ status: "SENT" });
  });

  it("AC3: the API answering that the bot was blocked ends the delivery for good, stamps the identity unreachable, and does not open the channel's breaker", async () => {
    const channel = await botChannel(dialect);
    const user = await person(dialect, "5001");
    api.reply("sendMessage", ANSWERS.blocked(dialect));
    const { breakerThreshold } = await getNotificationLimits();

    // More blocked people than it takes failures to open a breaker.
    for (let i = 0; i <= breakerThreshold; i++) {
      queues.notificationDeliveryQueue.add.mockClear();
      await runInComposition(WITH, () =>
        notify(GREETER_PINGED, { what: `news ${i}` }, { user: user.email! }),
      );
      for (const job of jobs()) await run(job);
      // Outside the channel's rate window, which is a second: this case is
      // about what a block is, not about how fast blocks may arrive. The
      // window is the channel's reservation log (#1451), and the attempts'
      // times, which are what is counted while the store is unreachable.
      await forgetChannelSlotsForTests(channel.id);
      await prisma.notificationAttempt.updateMany({
        data: { createdAt: new Date(Date.now() - 5_000) },
      });
    }

    // Final: one attempt each, classified terminal, never tried again.
    const made = await attempts();
    expect(made).toHaveLength(breakerThreshold + 1);
    expect(new Set(made.map((attempt) => attempt.failureClass))).toEqual(new Set(["terminal"]));
    expect(api.calls("sendMessage")).toHaveLength(breakerThreshold + 1);
    expect(await delivery()).toMatchObject({ status: "FAILED" });
    expect((await identity(dialect, "5001")).unreachableAt).toBeInstanceOf(Date);
    // One person's block is not the channel's outage.
    expect(await channelIsAvailable(channel.id)).toBe(true);
  });

  it("AC3 (the other side): a refused token is the channel's trouble and DOES open its breaker", async () => {
    const channel = await botChannel(dialect);
    const user = await person(dialect, "5001");
    api.reply("sendMessage", ANSWERS.unauthorised());
    const { breakerThreshold } = await getNotificationLimits();
    for (let i = 0; i <= breakerThreshold; i++) {
      queues.notificationDeliveryQueue.add.mockClear();
      await runInComposition(WITH, () =>
        notify(GREETER_PINGED, { what: `news ${i}` }, { user: user.email! }),
      );
      for (const job of jobs()) await run(job).catch(() => undefined);
      await forgetChannelSlotsForTests(channel.id);
      await prisma.notificationAttempt.updateMany({
        data: { createdAt: new Date(Date.now() - 5_000) },
      });
    }
    expect(await channelIsAvailable(channel.id)).toBe(false);
    expect((await identity(dialect, "5001")).unreachableAt).toBeNull();
  });

  it("AC3: a send that is delivered clears the stamp", async () => {
    await botChannel(dialect);
    const user = await person(dialect, "5001");
    await prisma.externalIdentity.updateMany({ data: { unreachableAt: new Date() } });

    await tell(user.email!);
    for (const job of jobs()) await run(job);

    expect((await identity(dialect, "5001")).unreachableAt).toBeNull();
  });

  it("AC4: a 429 with a wait puts the job back for that long, spends no attempt of the job's, and the send is made again only when it runs next", async () => {
    await botChannel(dialect);
    const user = await person(dialect, "5001");
    api.reply("sendMessage", ANSWERS.slowDown(7), ANSWERS.message("5001"));
    await tell(user.email!);

    const moveToDelayed = vi.fn(async (_at: number, _token?: string) => undefined);
    const [job] = jobs({ moveToDelayed } as unknown as Partial<Job<NotificationDeliveryJobData>>);
    const before = Date.now();
    await expect(run(job!, "lock-token")).rejects.toBeInstanceOf(DelayedError);

    // Put back for what the API said: seven seconds, not sooner.
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    const [at, token] = moveToDelayed.mock.calls[0]!;
    expect(token).toBe("lock-token");
    expect(at).toBeGreaterThanOrEqual(before + 7_000);
    expect(at).toBeLessThan(Date.now() + 7_500);
    // Nothing was sent again in the meantime, and the delivery is not over.
    expect(api.calls("sendMessage")).toHaveLength(1);
    expect(await attempts()).toEqual([
      {
        outcome: "FAILED",
        failureClass: "retry_here",
        error: "the messenger asked to be left alone for a while",
      },
    ]);
    expect((await delivery()).status).not.toBe("FAILED");

    // The job runs again when BullMQ brings it back: the same channel, sent.
    await run(job!, "lock-token");
    expect(api.calls("sendMessage")).toHaveLength(2);
    expect(await delivery()).toMatchObject({ status: "SENT" });
  });

  it("a 5xx is retried on the same channel", async () => {
    await botChannel(dialect);
    const user = await person(dialect, "5001");
    api.reply("sendMessage", ANSWERS.unavailable(), ANSWERS.message("5001"));
    await tell(user.email!);
    const [job] = jobs();
    await expect(run(job!)).rejects.toThrow("the messenger did not answer");
    expect((await attempts())[0]).toMatchObject({ outcome: "FAILED", failureClass: "retry_here" });
    await run(job!);
    expect(await delivery()).toMatchObject({ status: "SENT" });
  });

  it("AC10: the token is in no admin response, no stored row in the clear, no error and no log line", async () => {
    const lines: string[] = [];
    const record = (...args: unknown[]) => void lines.push(JSON.stringify(args));
    const spies = (["info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(record as never),
    );
    try {
      const channel = await botChannel(dialect);
      // The create's answer, the detail and the list: `hasToken`, never the token.
      expect(channel.config).toMatchObject({ dialect, hasToken: true, hasWebhookSecret: false });
      const detail = await admin("GET", `/admin/notifications/channels/${channel.id}`);
      const list = await admin("GET", "/admin/notifications/channels");
      const verify = await admin("POST", `/admin/notifications/channels/${channel.id}/verify`);
      for (const res of [detail, list, verify]) expect(res.body).not.toContain(FIXTURE_TOKEN);
      expect(api.calls("getMe")).toHaveLength(1);

      const [row] = await prisma.$queryRaw<{ config: string }[]>`
        SELECT "config"::text AS "config" FROM "notification_channels" WHERE "id" = ${channel.id}`;
      expect(row!.config).not.toContain(FIXTURE_TOKEN);

      // Every way a call fails: refused, unanswered, and a network error whose
      // own message holds the URL the token is in.
      const user = await person(dialect, "5001");
      const leaky = new Error(`connect ECONNREFUSED ${host}/bot${FIXTURE_TOKEN}/sendMessage`);
      api.reply("sendMessage", ANSWERS.unauthorised(), ANSWERS.blocked(dialect), () => leaky);
      const errors: string[] = [];
      for (let i = 0; i < 3; i++) {
        queues.notificationDeliveryQueue.add.mockClear();
        await runInComposition(WITH, () =>
          notify(GREETER_PINGED, { what: `n${i}` }, { user: user.email! }),
        );
        for (const job of jobs()) {
          await run(job).catch((error: unknown) =>
            errors.push(String(error), String((error as Error).stack)),
          );
        }
        await runInComposition(WITH, () => chatBotApi(channel.id).call("sendMessage", {})).catch(
          (error: unknown) =>
            errors.push(String(error), JSON.stringify(error), String((error as Error).cause)),
        );
      }
      const kept = await prisma.notificationAttempt.findMany({ select: { error: true } });
      const deliveries = await prisma.notificationDelivery.findMany({ select: { error: true } });
      const everything = [...errors, ...lines, JSON.stringify(kept), JSON.stringify(deliveries)];
      expect(everything.length).toBeGreaterThan(6);
      for (const text of everything) expect(text).not.toContain(FIXTURE_TOKEN);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("a channel that is not usable", () => {
  it("a dialect nobody speaks is refused where the channel is saved", async () => {
    const res = await admin("POST", "/admin/notifications/channels", {
      name: "Signal bot",
      type: "CHAT_BOT_API",
      config: { dialect: "signal", token: FIXTURE_TOKEN },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await prisma.notificationChannel.count()).toBe(0);
  });

  it("re-pointing a bot at the other messenger asks for the token again: it is a credential at one host", async () => {
    const channel = await botChannel("telegram");
    const moved = await admin("PATCH", `/admin/notifications/channels/${channel.id}`, {
      config: { dialect: "bale" },
    });
    expect(moved.statusCode, moved.body).toBe(422);
    const [row] = await prisma.$queryRaw<{ dialect: string }[]>`
      SELECT "config"->>'dialect' AS "dialect" FROM "notification_channels" WHERE "id" = ${channel.id}`;
    expect(row!.dialect).toBe("telegram");
  });
});
