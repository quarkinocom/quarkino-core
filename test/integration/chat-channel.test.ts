import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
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
const { channelSlotsHeldForTests } =
  await import("../../src/services/notifications/channel-rate.js");
const { reportUnavailableChannels, unavailableChannels } =
  await import("../../src/services/notifications/channels/availability.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");
const { logger } = await import("../../src/lib/logger.js");
const {
  fixtureMessengerModule,
  FIXTURE_CHAT_SENT,
  FIXTURE_CHAT_TYPE,
  FIXTURE_PINGED,
  MESSENGER,
  PARTNER,
} = await import("../fixtures/modules/fixture-messenger/module.js");

/**
 * A message in a chat with a bot, end to end (M81 T81.15).
 *
 * The instance is the kernel, the wallet and a fixture module that contributes what a
 * messenger's module will: two identity providers, a channel provider of the
 * `chat` kind whose configuration names which of them it addresses, and an
 * event. Nothing of the kernel names the fixture. The operator's part goes
 * through the back office's routes; the send is `notify()` and the worker's
 * own function, with the queue held so each job is run here, inside the
 * composition a worker of this instance would have.
 *
 * `OTHER` is the same instance without the module: what the same database
 * meets when the module is no longer composed.
 */
const MODULES = ["wallet", fixtureMessengerModule] as const;
const WITHOUT_IT = ["wallet"] as const;
const WITH = composeUnits(selectModules([...MODULES]).units);
const OTHER = composeUnits(selectModules([...WITHOUT_IT]).units);

let app: FastifyInstance;
let operator: { cookie: string };

beforeAll(async () => {
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
}, 60_000);
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  FIXTURE_CHAT_SENT.length = 0;
  await syncReferenceData(prisma, {
    modules: [...MODULES],
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  await setFeature("chat_notifications", true);
  operator = await asDeveloper(app);
});

const admin = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: object) =>
  app.inject({
    method,
    url,
    headers: { cookie: operator.cookie },
    ...(payload ? { payload } : {}),
  });

/** An operator configures a channel of the fixture's type, addressing one identity provider. */
async function channel(name: string, identityProvider: string) {
  const res = await admin("POST", "/admin/notifications/channels", {
    name,
    type: FIXTURE_CHAT_TYPE,
    config: { identityProvider },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; kind: string; available: boolean };
}

/** The event's chat route: `first` as its primary, each of `rest` a fallback after it. */
async function routeTo(first: string, ...rest: string[]) {
  const primary = await admin(
    "PATCH",
    `/admin/notifications/events/${FIXTURE_PINGED}/channels/chat`,
    {
      audience: "USER",
      isEnabled: true,
      channelId: first,
    },
  );
  expect(primary.statusCode, primary.body).toBe(200);
  for (const channelId of rest) {
    const step = await admin(
      "POST",
      `/admin/notifications/events/${FIXTURE_PINGED}/channels/chat/steps`,
      { audience: "USER", channelId },
    );
    expect(step.statusCode, step.body).toBeLessThan(300);
  }
}

let n = 0;
/** A person with an email address and, where given, a subject at each provider named. */
async function person(identities: Record<string, string> = {}) {
  const user = await prisma.user.create({
    data: { email: `chat-${process.pid}-${++n}@example.test`, locale: "en" },
  });
  for (const [provider, subject] of Object.entries(identities)) {
    await prisma.externalIdentity.create({
      data: { userId: user.id, provider, subject, verifiedAt: new Date() },
    });
  }
  return user;
}

const jobs = () =>
  queues.notificationDeliveryQueue.add.mock.calls.map(
    ([, data]) =>
      ({
        data,
        opts: { attempts: 1 },
        attemptsMade: 0,
      }) as unknown as Job<NotificationDeliveryJobData>,
  );

/** Tell the person, and run every job that made, as a worker composed like `composition` would. */
async function ping(email: string, composition = WITH) {
  const outcome = await runInComposition(WITH, () =>
    notify(
      FIXTURE_PINGED,
      { what: "the release", link: "https://example.test/r" },
      { user: email },
    ),
  );
  for (const job of jobs()) {
    await runInComposition(composition, () => processNotificationDelivery(job)).catch(
      () => undefined,
    );
  }
  return outcome;
}

const attempts = () =>
  prisma.notificationAttempt.findMany({
    orderBy: { createdAt: "asc" },
    select: { channelId: true, channelType: true, outcome: true, failureClass: true, error: true },
  });
const deliveries = () =>
  prisma.notificationDelivery.findMany({
    orderBy: { createdAt: "asc" },
    select: { channelType: true, channelKind: true, status: true, error: true, recipient: true },
  });

describe("a chat channel of a module's provider", () => {
  it("AC1: an operator creates a channel of the type, routes an event to it, and a person with an identity at its provider is told through it, with the attempt recorded", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    expect(bot).toMatchObject({ kind: "chat", available: true });
    // The row holds the module's type as text; the enum column, which the
    // client no longer reads, has no such value and is left null by the trigger.
    expect(
      await prisma.$queryRaw`SELECT "provider_type", "type"::text AS "legacy", "config"
                               FROM "notification_channels" WHERE "id" = ${bot.id}`,
    ).toEqual([
      {
        provider_type: FIXTURE_CHAT_TYPE,
        legacy: null,
        config: { identityProvider: MESSENGER.key },
      },
    ]);
    await routeTo(bot.id);
    const user = await person({ [MESSENGER.key]: "subject-4471" });

    const outcome = await ping(user.email!);

    expect(outcome).toMatchObject({ accepted: 1, skipped: [] });
    // Addressed to the person's subject at the channel's provider, not to the account.
    expect(FIXTURE_CHAT_SENT).toEqual([
      {
        config: { identityProvider: MESSENGER.key },
        message: {
          shape: "chat",
          to: "subject-4471",
          format: "markdown",
          text: "*Pinged* about the release.",
        },
      },
    ]);
    expect(await attempts()).toEqual([
      {
        channelId: bot.id,
        channelType: FIXTURE_CHAT_TYPE,
        outcome: "OK",
        failureClass: null,
        error: null,
      },
    ]);
    expect(await deliveries()).toEqual([
      {
        channelType: FIXTURE_CHAT_TYPE,
        channelKind: "chat",
        status: "SENT",
        error: null,
        recipient: user.id,
      },
    ]);
  });

  it("AC1: the template's buttons, saved by an operator, arrive with the message", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    await routeTo(bot.id);
    const saved = await admin(
      "PUT",
      `/admin/notifications/events/${FIXTURE_PINGED}/templates/chat`,
      {
        audience: "USER",
        locale: "en",
        subject: "Pinged",
        body: "Pinged about {{what}}.",
        buttons: [
          { text: "Read {{what}}", url: "{{link}}" },
          { text: "Mute", data: "mute:pings" },
        ],
      },
    );
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ supportsButtons: true });
    expect(
      (
        await prisma.notificationTemplate.findFirstOrThrow({
          where: { eventKey: FIXTURE_PINGED, channelKind: "chat", locale: "en" },
        })
      ).buttons,
    ).toEqual([
      { text: "Read {{what}}", url: "{{link}}" },
      { text: "Mute", data: "mute:pings" },
    ]);
    const user = await person({ [MESSENGER.key]: "subject-1" });

    await ping(user.email!);

    expect(FIXTURE_CHAT_SENT.map((sent) => sent.message)).toEqual([
      {
        shape: "chat",
        to: "subject-1",
        format: "markdown",
        text: "Pinged about the release.",
        buttons: [
          { text: "Read the release", url: "https://example.test/r" },
          { text: "Mute", data: "mute:pings" },
        ],
      },
    ]);
  });

  it("the preview of a chat template is the chat shape, with a sample address where a link is a placeholder", async () => {
    const saved = await admin(
      "PUT",
      `/admin/notifications/events/${FIXTURE_PINGED}/templates/chat`,
      {
        audience: "USER",
        locale: "en",
        subject: "Pinged",
        body: "*Pinged* about {{what}}.",
        buttons: [{ text: "Read", url: "{{link}}" }],
      },
    );
    expect(saved.statusCode, saved.body).toBe(200);
    const preview = await admin(
      "POST",
      `/admin/notifications/events/${FIXTURE_PINGED}/templates/chat/preview`,
      { audience: "USER", locale: "en" },
    );
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toEqual({
      shape: "chat",
      to: "[recipient]",
      format: "markdown",
      // The sample value's brackets are the markup's own characters, escaped.
      text: "*Pinged* about \\[what\\].",
      buttons: [{ text: "Read", url: "https://example.test/link" }],
      unresolved: [],
    });
  });

  it("AC7: nine buttons, or one that neither links nor answers, are refused where the template is saved, and nothing is stored", async () => {
    const put = (buttons: object[]) =>
      admin("PUT", `/admin/notifications/events/${FIXTURE_PINGED}/templates/chat`, {
        audience: "USER",
        locale: "en",
        subject: "Pinged",
        body: "Pinged about {{what}}.",
        buttons,
      });
    const nine = await put(
      Array.from({ length: 9 }, (_, i) => ({ text: `B${i}`, url: `https://example.test/${i}` })),
    );
    expect(nine.statusCode, nine.body).toBe(422);
    expect(nine.json().error).toMatchObject({ key: "notification.buttons_invalid" });
    expect(Object.keys(nine.json().error.details.fields)).toEqual(["buttons"]);
    expect(nine.json().error.message).toMatch(/at most 8 buttons, and this one has 9/);
    const neither = await put([{ text: "Nothing" }]);
    expect(neither.statusCode, neither.body).toBe(422);
    expect(neither.json().error.message).toMatch(/neither a link nor data/);
    const undeclared = await put([{ text: "Open", url: "{{secret}}" }]);
    expect(undeclared.statusCode, undeclared.body).toBe(400);
    expect(
      (
        await prisma.notificationTemplate.findMany({
          where: { eventKey: FIXTURE_PINGED, channelKind: "chat" },
        })
      ).map((row) => row.buttons),
    ).toEqual([null]);
  });

  it("buttons belong to a chat template: on a template of another kind they are refused, naming the field, and nothing is stored", async () => {
    await syncReferenceData(prisma, {
      modules: [...MODULES],
      only: ["notifications.events", "notifications.routes", "notifications.templates"],
    });
    const before = await prisma.notificationTemplate.findFirstOrThrow({
      where: { eventKey: "auth.otp_code", channelKind: "email" },
    });
    const res = await admin("PUT", "/admin/notifications/events/auth.otp_code/templates/email", {
      audience: before.audience,
      locale: before.locale,
      subject: before.subject,
      body: before.body,
      buttons: [{ text: "Open", url: "https://example.test" }],
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.key).toBe("notification.buttons_not_supported_for_kind");
    expect(Object.keys(res.json().error.details.fields)).toEqual(["buttons"]);
    expect(
      await prisma.notificationTemplate.findUniqueOrThrow({ where: { id: before.id } }),
    ).toEqual(before);
  });

  it("AC7: a stored template with nine buttons is refused at the render, before a send: the delivery is skipped with the reason", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    await routeTo(bot.id);
    // Written past the service, as a restore or a hand edit would.
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: FIXTURE_PINGED, channelKind: "chat" },
      data: {
        buttons: Array.from({ length: 9 }, (_, i) => ({ text: `B${i}`, data: `b:${i}` })),
      },
    });
    const user = await person({ [MESSENGER.key]: "subject-1" });

    const outcome = await ping(user.email!);

    expect(outcome.accepted).toBe(0);
    expect(outcome.skipped).toEqual([
      "a chat message carries at most 8 buttons, and this one has 9",
    ]);
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(FIXTURE_CHAT_SENT).toEqual([]);
    expect((await deliveries()).map((d) => d.status)).toEqual(["SKIPPED"]);
  });

  it("AC2: a person with no identity at the channel's provider is passed over, the next on the route is tried, and nothing is counted against the channel", async () => {
    const partner = await channel("Partner bot", PARTNER.key);
    const messenger = await channel("Messenger bot", MESSENGER.key);
    await routeTo(partner.id, messenger.id);
    const user = await person({ [MESSENGER.key]: "subject-77" });

    await ping(user.email!);

    expect(await attempts()).toEqual([
      {
        channelId: partner.id,
        channelType: FIXTURE_CHAT_TYPE,
        outcome: "REFUSED",
        failureClass: "terminal",
        error: "recipient has no identity at this channel's provider",
      },
      {
        channelId: messenger.id,
        channelType: FIXTURE_CHAT_TYPE,
        outcome: "OK",
        failureClass: null,
        error: null,
      },
    ]);
    // One send, by the second channel, to the subject the SECOND provider knows.
    expect(FIXTURE_CHAT_SENT.map((sent) => [sent.config, sent.message.to])).toEqual([
      [{ identityProvider: MESSENGER.key }, "subject-77"],
    ]);
    expect((await deliveries()).map((d) => d.status)).toEqual(["SENT"]);
    // Passed over is not failed, and is not a send: no health row, and the
    // first channel's rate is untouched: no slot taken from its reservation
    // log (#1451), and no attempt for the count used while the store is
    // unreachable.
    expect(await prisma.notificationChannelHealth.count({ where: { channelId: partner.id } })).toBe(
      0,
    );
    expect(await channelSlotsHeldForTests(partner.id)).toBe(0);
    expect(await channelSlotsHeldForTests(messenger.id)).toBe(1);
    expect(
      await prisma.notificationAttempt.count({
        where: { channelId: partner.id, outcome: { not: "REFUSED" } },
      }),
    ).toBe(0);
  });

  it("AC2: with no identity at any channel's provider nothing is sent, and the delivery ends failed and terminal with the reason", async () => {
    const partner = await channel("Partner bot", PARTNER.key);
    const messenger = await channel("Messenger bot", MESSENGER.key);
    await routeTo(partner.id, messenger.id);
    const user = await person();

    await ping(user.email!);

    expect((await attempts()).map((a) => [a.channelId, a.outcome])).toEqual([
      [partner.id, "REFUSED"],
      [messenger.id, "REFUSED"],
    ]);
    expect(FIXTURE_CHAT_SENT).toEqual([]);
    expect(
      await prisma.notificationDelivery.findFirstOrThrow({
        select: { status: true, failureClass: true, error: true },
      }),
    ).toEqual({
      status: "FAILED",
      failureClass: "terminal",
      error: "recipient has no identity at this channel's provider",
    });
  });

  it("AC8: with the feature `chat_notifications` off no chat channel sends, one cannot be added, and a queued message is stopped at the worker", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    await routeTo(bot.id);
    const user = await person({ [MESSENGER.key]: "subject-1" });

    // Queued while the feature was on, delivered after it went off.
    await runInComposition(WITH, () =>
      notify(
        FIXTURE_PINGED,
        { what: "the release", link: "https://example.test/r" },
        { user: user.email! },
      ),
    );
    const queued = jobs();
    expect(queued).toHaveLength(1);
    await setFeature("chat_notifications", false);
    await runInComposition(WITH, () => processNotificationDelivery(queued[0]!));
    expect(FIXTURE_CHAT_SENT).toEqual([]);
    expect(await attempts()).toMatchObject([{ outcome: "REFUSED", failureClass: "terminal" }]);
    expect((await deliveries()).map((d) => d.status)).toEqual(["SKIPPED"]);

    // And a message asked for while it is off is never queued.
    vi.clearAllMocks();
    const outcome = await ping(user.email!);
    expect(outcome.accepted).toBe(0);
    expect(outcome.skipped).toHaveLength(1);
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(FIXTURE_CHAT_SENT).toEqual([]);

    const refused = await admin("POST", "/admin/notifications/channels", {
      name: "Second bot",
      type: FIXTURE_CHAT_TYPE,
      config: { identityProvider: MESSENGER.key },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.key).toBe("notification.channel_kind_feature_off");
    expect(await prisma.notificationChannel.count()).toBe(1);

    // On again, the same person is told: the switch was the only thing in the way.
    await setFeature("chat_notifications", true);
    await ping(user.email!);
    expect(FIXTURE_CHAT_SENT.map((sent) => sent.message.to)).toEqual(["subject-1"]);
  });

  it("the operator's own test of a chat channel goes to their subject, and is refused where they have none", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    const none = await admin("POST", `/admin/notifications/channels/${bot.id}/test`);
    expect(none.statusCode, none.body).toBe(400);
    expect(none.json().error.key).toBe("notification.test_no_chat_identity");
    expect(FIXTURE_CHAT_SENT).toEqual([]);

    const me = await prisma.user.findFirstOrThrow({
      where: { email: { contains: "@" } },
      orderBy: { createdAt: "asc" },
    });
    await prisma.externalIdentity.create({
      data: {
        userId: me.id,
        provider: MESSENGER.key,
        subject: "operator-9",
        verifiedAt: new Date(),
      },
    });
    const sent = await admin("POST", `/admin/notifications/channels/${bot.id}/test`);
    expect(sent.json()).toMatchObject({ ok: true });
    expect(FIXTURE_CHAT_SENT.map((s) => s.message.to)).toEqual(["operator-9"]);
  });
});

describe("AC4: a stored channel whose provider is not composed", () => {
  it("the instance boots, says which channel it cannot use, and leaves the row as it was", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    const before = await prisma.notificationChannel.findUniqueOrThrow({ where: { id: bot.id } });
    const warn = vi.spyOn(logger, "warn");

    const other = await buildApp({ modules: [...WITHOUT_IT], verifyStoredData: true });
    try {
      await expect(other.ready()).resolves.toBeDefined();
    } finally {
      await other.close();
    }

    expect(
      warn.mock.calls.filter(([, message]) => /no composed module declares/.test(String(message))),
    ).toEqual([
      [
        { channels: [{ id: bot.id, name: "Fixture bot", type: FIXTURE_CHAT_TYPE }] },
        expect.stringMatching(/switched off until its module is composed again/),
      ],
    ]);
    warn.mockRestore();
    expect(await prisma.notificationChannel.findUniqueOrThrow({ where: { id: bot.id } })).toEqual(
      before,
    );
    // With the module, nothing is reported.
    expect(await unavailableChannels(WITH)).toEqual([]);
    await expect(reportUnavailableChannels(OTHER)).resolves.toBeUndefined();
  });

  it("the back office's list reports it as unavailable, and as available where the module is composed", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    const other = await buildApp({ modules: [...WITHOUT_IT] });
    try {
      await other.ready();
      const list = await other.inject({
        method: "GET",
        url: "/admin/notifications/channels",
        headers: { cookie: (await asDeveloper(other)).cookie },
      });
      expect(list.statusCode, list.body).toBe(200);
      const rows = (list.json().channels ?? list.json().data ?? list.json()) as {
        id: string;
        type: string;
        available: boolean;
        configFields: unknown[];
      }[];
      expect(rows.filter((row) => row.id === bot.id)).toMatchObject([
        { type: FIXTURE_CHAT_TYPE, available: false, configFields: [] },
      ]);
    } finally {
      await other.close();
    }
    const here = await admin("GET", "/admin/notifications/channels");
    const rows = (here.json().channels ?? here.json().data ?? here.json()) as {
      id: string;
      available: boolean;
    }[];
    expect(rows.find((row) => row.id === bot.id)).toMatchObject({ available: true });
  });

  it("a send through it is recorded as refused, and nothing is sent", async () => {
    const bot = await channel("Fixture bot", MESSENGER.key);
    await routeTo(bot.id);
    const user = await person({ [MESSENGER.key]: "subject-1" });

    // Queued while the module was composed; delivered by a worker without it.
    await ping(user.email!, OTHER);

    expect(await attempts()).toEqual([
      {
        channelId: bot.id,
        channelType: FIXTURE_CHAT_TYPE,
        outcome: "REFUSED",
        failureClass: "retry_elsewhere",
        error: "no provider registered for this channel type",
      },
    ]);
    expect(FIXTURE_CHAT_SENT).toEqual([]);
    expect((await deliveries()).map((d) => d.status)).toEqual(["FAILED"]);
  });
});
