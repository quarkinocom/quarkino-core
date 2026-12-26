import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Worker } from "bullmq";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asDeveloper } = await import("../../helpers/actors.js");
const { expectFieldValidationError } = await import("../../helpers/contract.js");
const { runInComposition } = await import("../../../src/modules/composed.js");
const { composeUnits } = await import("../../../src/modules/composition.js");
const { selectModules } = await import("../../../src/modules/selection.js");
const {
  AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY,
  AUTH_REGISTRATION_OPEN_KEY,
  AUTH_SETTINGS_GROUP,
} = await import("../../../src/services/settings/auth-settings.js");
const { requestLogSerializer } = await import("../../../src/config/log-redact.js");
const { setChatBotTransportForTests } =
  await import("../../../src/services/chat-bots/transport.js");
const { closeChatBotQueue, countChatTurnJobs, drainChatBotQueue } =
  await import("../../../src/services/chat-bots/queue.js");
const { chatBotTiming, processChatTurnJob } =
  await import("../../../src/services/chat-bots/updates.js");
const { setChatWebhook } = await import("../../../src/services/chat-bots/webhook-registration.js");
const { startChatBotUpdatesWorker } =
  await import("../../../src/lib/queue/workers/chat-bot-updates.worker.js");
const { chatGreeterModule, greeter, resetGreeter } =
  await import("../../fixtures/modules/chat-greeter/module.js");
const { ANSWERS, FIXTURE_TOKEN, UPDATES, recordedApi } =
  await import("../../fixtures/chat-bots/recorded.js");

/**
 * A messenger's updates, received (M81 T81.16 AC5, AC6, AC7, AC8, AC11), for
 * each dialect. The webhook is the app's own route. The queue is the module's
 * real one, in Redis. Most cases take a chat's turn by calling what the
 * worker's job calls, so each step is seen; the cases that are about the
 * worker (the whole path, and the order under deliveries that race) start the
 * module's real worker and post over real connections.
 */
const MODULES = ["wallet", "payments", "chat_bots", chatGreeterModule] as const;
const WITH = composeUnits(selectModules([...MODULES]).units);
const api = recordedApi();
const TIMING = { ...chatBotTiming };

let app: FastifyInstance;
let base: string;
let operator: { cookie: string };

beforeAll(async () => {
  app = await buildApp({ modules: [...MODULES] });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  setChatBotTransportForTests(null);
  await closeChatBotQueue();
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  await drainChatBotQueue();
  api.reset();
  resetGreeter();
  Object.assign(chatBotTiming, TIMING);
  setChatBotTransportForTests(api.transport);
  // A bot is a chat channel, and a chat channel is added only where the
  // kind's own switch is on.
  await setFeature("chat_notifications", true);
  await setFeature("chat_bots", true);
  operator = await asDeveloper(app);
});

type Dialect = "telegram" | "bale";

/** A bot channel with its webhook set: what an operator and `chat:webhook:set` leave. */
async function bot(dialect: Dialect, name = `${dialect} bot`) {
  const res = await app.inject({
    method: "POST",
    url: "/admin/notifications/channels",
    headers: { cookie: operator.cookie },
    payload: { name, type: "CHAT_BOT_API", config: { dialect, token: FIXTURE_TOKEN } },
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = (res.json() as { id: string }).id;
  api.reply("setWebhook", ANSWERS.done());
  await runInComposition(WITH, () => setChatWebhook(id, { baseUrl: "https://bot.example.test" }));
  // The secret is what the messenger was told, and nothing else knows it.
  const told = api.calls("setWebhook").at(-1)!.params as { url: string; secret_token?: string };
  const secret = dialect === "telegram" ? told.secret_token! : told.url.split("/").at(-1)!;
  return { id, secret, told };
}

/** The request a messenger makes, with the proof its dialect carries. */
function delivery(dialect: Dialect, channel: { id: string; secret: string }, update: unknown) {
  return dialect === "telegram"
    ? {
        method: "POST" as const,
        url: `/webhooks/chat/${channel.id}`,
        headers: { "x-telegram-bot-api-secret-token": channel.secret },
        payload: update as object,
      }
    : {
        method: "POST" as const,
        url: `/webhooks/chat/${channel.id}/${channel.secret}`,
        payload: update as object,
      };
}

const turn = (channelId: string, chatId: string) =>
  runInComposition(WITH, () => processChatTurnJob({ channelId, chatId }));
const rows = () =>
  prisma.chatBotUpdate.findMany({
    orderBy: { updateId: "asc" },
    select: {
      updateId: true,
      chatId: true,
      kind: true,
      status: true,
      attempts: true,
      reason: true,
      userId: true,
    },
  });
/** What the fixture's handler says to somebody it may not make an account for (plain text). */
const CLOSED_REPLY = "No new accounts are taken here.";
const queued = async () => (await countChatTurnJobs()).pending;
const allowAccountsFrom = (...providers: string[]) =>
  prisma.setting.upsert({
    where: { key: AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY },
    update: { value: providers.join(",") },
    create: {
      key: AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY,
      group: AUTH_SETTINGS_GROUP,
      label: "providers",
      type: "TEXT",
      value: providers.join(","),
    },
  });

/** Everything the two paths share: one handler, and a dialect that changes the proof only. */
function webhookOf(dialect: Dialect) {
  const other: Dialect = dialect === "telegram" ? "bale" : "telegram";

  it("chat:webhook:set tells the messenger where to post with a new secret, stores it boxed, and the channel's detail says it is set", async () => {
    const channel = await bot(dialect);
    expect(channel.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    if (dialect === "telegram") {
      expect(channel.told).toMatchObject({
        url: `https://bot.example.test/webhooks/chat/${channel.id}`,
        secret_token: channel.secret,
      });
    } else {
      // Bale's setWebhook takes a URL and nothing else.
      expect(channel.told).toEqual({
        url: `https://bot.example.test/webhooks/chat/${channel.id}/${channel.secret}`,
      });
    }
    const detail = await app.inject({
      method: "GET",
      url: `/admin/notifications/channels/${channel.id}`,
      headers: { cookie: operator.cookie },
    });
    expect((detail.json() as { config: object }).config).toMatchObject({
      hasWebhookSecret: true,
      webhookUrl: `https://bot.example.test/webhooks/chat/${channel.id}`,
    });
    expect(detail.body).not.toContain(channel.secret);
    const [row] = await prisma.$queryRaw<{ config: string }[]>`
      SELECT "config"::text AS "config" FROM "notification_channels" WHERE "id" = ${channel.id}`;
    expect(row!.config).not.toContain(channel.secret);

    // Run again: another secret, and the first no longer proves anything.
    const update = UPDATES.text(dialect, 1, 5001, "hi");
    api.reply("setWebhook", ANSWERS.done());
    await runInComposition(WITH, () =>
      setChatWebhook(channel.id, { baseUrl: "https://bot.example.test" }),
    );
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(401);
  });

  it("🔴 #341: a registration whose answer is lost leaves both secrets accepted, until one is answered", async () => {
    const channel = await bot(dialect);
    const proves = async (secret: string, updateId: number) =>
      (
        await app.inject(
          delivery(dialect, { ...channel, secret }, UPDATES.text(dialect, updateId, 5001, "hi")),
        )
      ).statusCode;
    const register = () =>
      runInComposition(WITH, () =>
        setChatWebhook(channel.id, { baseUrl: "https://bot.example.test" }),
      );
    const secretTold = () => {
      const { params } = api.calls("setWebhook").at(-1)!;
      return dialect === "telegram"
        ? String(params.secret_token)
        : String(params.url).split("/").at(-1)!;
    };

    api.reply("setWebhook", () => new Error("socket hang up"));
    const calls = api.calls("setWebhook").length;
    await expect(register()).rejects.toThrow(/did not answer/);
    expect(api.calls("setWebhook")).toHaveLength(calls + 2);
    const fresh = secretTold();
    expect(fresh).not.toBe(channel.secret);
    // Whichever the messenger holds, its updates come in; a third opens nothing.
    expect(await proves(channel.secret, 11)).toBe(200);
    expect(await proves(fresh, 12)).toBe(200);
    expect(await proves("x".repeat(43), 13)).toBe(401);

    // Lost again: the same new secret is offered, so there are never three.
    await expect(register()).rejects.toThrow(/did not answer/);
    expect(secretTold()).toBe(fresh);
    expect(await proves(channel.secret, 14)).toBe(200);

    // Answered: the old one opens nothing more.
    api.reply("setWebhook", ANSWERS.done());
    await register();
    expect(secretTold()).toBe(fresh);
    expect(await proves(fresh, 15)).toBe(200);
    expect(await proves(channel.secret, 16)).toBe(401);
  });

  it("an answer lost once and given the second time settles it (#341)", async () => {
    const channel = await bot(dialect);
    api.reply("setWebhook", () => new Error("timeout"), ANSWERS.done());
    await runInComposition(WITH, () =>
      setChatWebhook(channel.id, { baseUrl: "https://bot.example.test" }),
    );
    const update = UPDATES.text(dialect, 21, 5001, "hi");
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(401);
  });

  it("🔴 review A2: the channel API cannot choose the webhook's secret: a create or an edit that carries one is 422 by field, the secret the messenger holds still proves and the operator's does not; the same requests without it go through", async () => {
    const SYSTEM_OWNED = "Set by the system; it cannot be written here.";
    const KNOWN = "a-secret-the-operator-knows-0000000000000000";
    const patch = (id: string, payload: object) =>
      app.inject({
        method: "PATCH",
        url: `/admin/notifications/channels/${id}`,
        headers: { cookie: operator.cookie },
        payload,
      });

    // On create: nothing is made.
    const made = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: { cookie: operator.cookie },
      payload: {
        name: "forged",
        type: "CHAT_BOT_API",
        config: {
          dialect,
          token: FIXTURE_TOKEN,
          webhookSecret: KNOWN,
          webhookUrl: "https://elsewhere.example.test/hook",
        },
      },
    });
    expect(expectFieldValidationError(made).details?.fields).toEqual({
      webhookSecret: SYSTEM_OWNED,
      webhookUrl: SYSTEM_OWNED,
    });
    expect(await prisma.notificationChannel.count({ where: { name: "forged" } })).toBe(0);

    // On an edit: the channel is as `chat:webhook:set` left it.
    const channel = await bot(dialect);
    const before = await prisma.notificationChannel.findUniqueOrThrow({
      where: { id: channel.id },
    });
    const edited = await patch(channel.id, { name: "renamed", config: { webhookSecret: KNOWN } });
    expect(expectFieldValidationError(edited).details?.fields).toEqual({
      webhookSecret: SYSTEM_OWNED,
    });
    const moved = await patch(channel.id, {
      config: { webhookUrl: "https://elsewhere.example.test/hook" },
    });
    expect(expectFieldValidationError(moved).details?.fields).toEqual({
      webhookUrl: SYSTEM_OWNED,
    });
    const after = await prisma.notificationChannel.findUniqueOrThrow({ where: { id: channel.id } });
    expect([after.name, after.config]).toEqual([before.name, before.config]);

    // What the forgery was for: an update presented with the operator's value.
    const update = UPDATES.text(dialect, 1, 5001, "hi");
    const forged = await app.inject(delivery(dialect, { id: channel.id, secret: KNOWN }, update));
    expect(forged.statusCode).toBe(401);
    expect(await rows()).toEqual([]);
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(200);
    expect(await rows()).toHaveLength(1);

    // The other direction, by the same operator on the same channel: an edit
    // that changes neither field goes through, whether it leaves them out or
    // sends back what a form read (the address as stored, the secret's empty
    // "leave it alone").
    const plain = await patch(channel.id, { name: "renamed" });
    expect(plain.statusCode, plain.body).toBe(200);
    const echoed = await patch(channel.id, {
      config: {
        webhookSecret: "",
        webhookUrl: (before.config as { webhookUrl: string }).webhookUrl,
      },
    });
    expect(echoed.statusCode, echoed.body).toBe(200);
    const kept = await prisma.notificationChannel.findUniqueOrThrow({ where: { id: channel.id } });
    expect([kept.name, kept.config]).toEqual(["renamed", before.config]);
    // The form is told which fields are not its own.
    expect(
      (plain.json() as { configFields: { name: string; systemOwned?: boolean }[] }).configFields
        .filter((field) => field.systemOwned)
        .map((field) => field.name),
    ).toEqual(["webhookSecret", "webhookSecretBefore", "webhookUrl"]);
  });

  it("review A2: re-pointing the bot at the other messenger drops the webhook the system set for the first: nobody is asked for a secret they cannot have, and the old one proves nothing", async () => {
    const channel = await bot(dialect);
    const update = UPDATES.text(dialect, 1, 5001, "hi");

    const moved = await app.inject({
      method: "PATCH",
      url: `/admin/notifications/channels/${channel.id}`,
      headers: { cookie: operator.cookie },
      payload: { config: { dialect: other, token: FIXTURE_TOKEN } },
    });

    expect(moved.statusCode, moved.body).toBe(200);
    expect((moved.json() as { config: object }).config).toMatchObject({
      dialect: other,
      hasWebhookSecret: false,
      webhookUrl: null,
    });
    // Presented as either messenger would present it.
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(401);
    expect((await app.inject(delivery(other, channel, update))).statusCode).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it("AC5: a wrong or a missing secret is 401, and nothing is recorded or enqueued", async () => {
    const channel = await bot(dialect);
    const update = UPDATES.text(dialect, 1, 5001, "hi");
    const right = delivery(dialect, channel, update);
    const withSecret = (secret: string) => delivery(dialect, { id: channel.id, secret }, update);

    const refused = [
      // Wrong, empty-ish, and a prefix of the right one.
      withSecret("wrong"),
      withSecret(channel.secret.slice(0, -1)),
      withSecret(`${channel.secret}x`),
      // Missing altogether.
      { method: "POST" as const, url: `/webhooks/chat/${channel.id}`, payload: update },
      // The right secret, presented the OTHER dialect's way.
      delivery(other, channel, update),
      // A channel that does not exist, with the right secret of one that does.
      delivery(dialect, { id: "no-such-channel", secret: channel.secret }, update),
    ];
    for (const request of refused) {
      const res = await app.inject(request);
      expect(res.statusCode, `${request.url} ${JSON.stringify(request.headers ?? {})}`).toBe(401);
      expect(res.json()).toEqual({ error: "unauthorised" });
    }
    expect(await prisma.chatBotUpdate.count()).toBe(0);
    expect(await queued()).toBe(0);

    // And the proof itself is what was missing: the same update gets through.
    expect((await app.inject(right)).statusCode).toBe(200);
    expect(await prisma.chatBotUpdate.count()).toBe(1);
  });

  it("AC5: a channel that is switched off, or whose webhook was never set, proves nothing", async () => {
    const channel = await bot(dialect);
    const update = UPDATES.text(dialect, 1, 5001, "hi");
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: { isActive: false },
    });
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(401);

    const fresh = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: { cookie: operator.cookie },
      payload: { name: "unset", type: "CHAT_BOT_API", config: { dialect, token: FIXTURE_TOKEN } },
    });
    const unset = { id: (fresh.json() as { id: string }).id, secret: "" };
    for (const secret of ["", "undefined", "null"]) {
      const res = await app.inject(delivery(dialect, { ...unset, secret: secret || "x" }, update));
      expect(res.statusCode).toBe(401);
    }
    expect(await prisma.chatBotUpdate.count()).toBe(0);
  });

  it("with the module's feature off there is no webhook: 404, whatever is presented", async () => {
    const channel = await bot(dialect);
    await setFeature("chat_bots", false);
    const res = await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 1, 5001, "hi")));
    expect(res.statusCode).toBe(404);
    expect(await prisma.chatBotUpdate.count()).toBe(0);
  });

  it("answers 200 at once: the update is a row and a job, and no handler has run", async () => {
    const channel = await bot(dialect);
    const res = await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 7, 5001, "hi")));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(await rows()).toEqual([
      {
        updateId: 7n,
        chatId: "5001",
        kind: "message",
        status: "PENDING",
        attempts: 0,
        reason: null,
        userId: null,
      },
    ]);
    expect(await queued()).toBe(1);
    expect(greeter.turns).toEqual([]);
  });

  it("a body that is not an update is acknowledged and ignored: the messenger cannot mend it", async () => {
    const channel = await bot(dialect);
    for (const payload of [{ hello: "world" }, { update_id: "seven" }]) {
      const res = await app.inject(delivery(dialect, channel, payload));
      expect(res.statusCode).toBe(200);
    }
    expect(await prisma.chatBotUpdate.count()).toBe(0);
  });

  it("AC6: the same update id twice, and five times at once, is one row and the handler runs once", async () => {
    const channel = await bot(dialect);
    await allowAccountsFrom(dialect);
    const update = UPDATES.text(dialect, 9, 5001, "hi");
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(200);
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(200);
    const together = await Promise.all(
      Array.from({ length: 5 }, () => app.inject(delivery(dialect, channel, update))),
    );
    expect(together.map((res) => res.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(await prisma.chatBotUpdate.count()).toBe(1);

    // Every job the deliveries left is run: the row was handled by the first.
    for (let i = 0; i < 4; i++) await turn(channel.id, "5001");
    expect(greeter.turns.map((seen) => seen.updateId)).toEqual(["9"]);
    expect((await rows())[0]).toMatchObject({ status: "HANDLED", attempts: 1 });

    // Delivered once more after it was handled: still one turn.
    expect((await app.inject(delivery(dialect, channel, update))).statusCode).toBe(200);
    await turn(channel.id, "5001");
    expect(greeter.turns).toHaveLength(1);
    // One handler turn is one reply: nobody is greeted twice.
    expect(api.calls("sendMessage")).toHaveLength(1);
  });

  it("AC6: the id is the channel's: the same id on another bot is another update", async () => {
    const first = await bot(dialect, "first");
    const second = await bot(dialect, "second");
    const update = UPDATES.text(dialect, 9, 5001, "hi");
    await app.inject(delivery(dialect, first, update));
    await app.inject(delivery(dialect, second, update));
    expect(await prisma.chatBotUpdate.count()).toBe(2);
  });

  it("AC8: a handler that throws is tried again after a wait that holds the chat's later updates, and after the last try is kept as failed while the chat goes on", async () => {
    const channel = await bot(dialect);
    chatBotTiming.backoffMs = () => 60_000;
    greeter.before = (update) => {
      if (update.updateId === "1") throw new Error("the handler broke");
    };
    await app.inject(delivery(dialect, channel, UPDATES.button(dialect, 1, 5001, "a")));
    await app.inject(delivery(dialect, channel, UPDATES.button(dialect, 2, 5001, "b")));
    await drainChatBotQueue();

    // First try: it threw, so it waits, and update 2 waits behind it.
    expect(await turn(channel.id, "5001")).toBe("waiting");
    const [first] = await prisma.chatBotUpdate.findMany({ where: { updateId: 1n } });
    expect(first).toMatchObject({
      status: "PENDING",
      attempts: 1,
      reason: "Error: the handler broke",
    });
    expect(first!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    // A job to come back was left, delayed.
    expect((await countChatTurnJobs()).delayed).toBe(1);

    // Not before its time: a turn taken now runs nothing.
    expect(await turn(channel.id, "5001")).toBe("waiting");
    expect(greeter.turns.map((seen) => seen.updateId)).toEqual(["1"]);
    expect((await rows())[1]).toMatchObject({ updateId: 2n, status: "PENDING", attempts: 0 });

    // Its time comes, again and again, to the last try.
    for (let attempt = 2; attempt <= chatBotTiming.maxAttempts; attempt++) {
      await prisma.chatBotUpdate.updateMany({
        where: { updateId: 1n },
        data: { nextAttemptAt: new Date(Date.now() - 1) },
      });
      await turn(channel.id, "5001");
    }

    // Kept for an operator, with why; and the chat was not held for ever.
    expect(await rows()).toEqual([
      {
        updateId: 1n,
        chatId: "5001",
        kind: "button",
        status: "FAILED",
        attempts: chatBotTiming.maxAttempts,
        reason: "Error: the handler broke",
        userId: null,
      },
      {
        updateId: 2n,
        chatId: "5001",
        kind: "button",
        status: "HANDLED",
        attempts: 1,
        reason: null,
        userId: null,
      },
    ]);
    expect(greeter.turns.map((seen) => seen.updateId)).toEqual(["1", "1", "1", "1", "1", "2"]);
  });

  it("AC8: a handler that never returns is a failed try, not a chat held for ever", async () => {
    const channel = await bot(dialect);
    chatBotTiming.handlerTimeoutMs = 50;
    chatBotTiming.maxAttempts = 1;
    greeter.before = () => new Promise<void>(() => undefined);
    await app.inject(delivery(dialect, channel, UPDATES.button(dialect, 1, 5001, "a")));
    expect(await turn(channel.id, "5001")).toBe("done");
    expect((await rows())[0]).toMatchObject({
      status: "FAILED",
      reason: "HandlerTimeoutError: the handler did not return within 50 ms",
    });
  });

  it("a messenger that says how long to wait is obeyed for the update's next try", async () => {
    const channel = await bot(dialect);
    await allowAccountsFrom(dialect);
    api.reply("sendMessage", ANSWERS.slowDown(9));
    await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 1, 5001, "hi")));
    const before = Date.now();
    expect(await turn(channel.id, "5001")).toBe("waiting");
    const [row] = await prisma.chatBotUpdate.findMany();
    expect(row!.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + 9_000);
    expect(row!.nextAttemptAt.getTime()).toBeLessThan(Date.now() + 9_500);
  });

  describe("with the module's worker running", () => {
    let worker: Worker | undefined;
    beforeEach(async () => {
      worker = startChatBotUpdatesWorker();
      await worker.waitUntilReady();
    });
    afterEach(async () => {
      await worker?.close();
      worker = undefined;
    });

    const handled = (count: number) =>
      vi.waitFor(
        async () => {
          const open = await prisma.chatBotUpdate.count({ where: { status: { not: "PENDING" } } });
          expect(open).toBe(count);
        },
        { timeout: 15_000, interval: 25 },
      );

    it("AC11: a first message from a new subject makes an account and gets a reply; the second is the same person", async () => {
      const channel = await bot(dialect);
      await allowAccountsFrom(dialect);

      await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 1, 5001, "/start")));
      await handled(1);

      // The account: no email, no phone, reached by the messenger's id alone.
      const identity = await prisma.externalIdentity.findUniqueOrThrow({
        where: { provider_subject: { provider: dialect, subject: "5001" } },
        include: { user: true },
      });
      expect(identity.user).toMatchObject({ email: null, phone: null });
      expect(identity.profile).toEqual({ displayName: "Sara Ahmadi" });
      expect(await prisma.user.count({ where: { id: identity.userId } })).toBe(1);
      // The reply, to the chat, through the channel's own bot.
      const replies = api.calls("sendMessage");
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({ token: FIXTURE_TOKEN, params: { chat_id: "5001" } });
      expect(replies[0]!.params.text).toBe(
        dialect === "telegram" ? "Welcome, *Sara Ahmadi*\\." : "Welcome, *Sara Ahmadi* .",
      );
      // The update names the account it turned out to be from.
      expect((await rows())[0]).toMatchObject({ status: "HANDLED", userId: identity.userId });
      expect(greeter.turns[0]).toMatchObject({ isNewUser: true, userId: identity.userId });

      await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 2, 5001, "hello")));
      await handled(2);
      expect(greeter.turns[1]).toMatchObject({ isNewUser: false, userId: identity.userId });
      expect(api.calls("sendMessage")[1]!.params.text).toBe(
        dialect === "telegram" ? "Hello again\\." : "Hello again.",
      );
      expect(await prisma.externalIdentity.count()).toBe(1);
    });

    it("AC11: where the operator has not listed the messenger, nobody is made an account by writing to a bot, and the handler still answers the person", async () => {
      const channel = await bot(dialect);
      chatBotTiming.maxAttempts = 1;
      const users = await prisma.user.count();
      await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 1, 5001, "/start")));
      await handled(1);
      expect(await prisma.user.count()).toBe(users);
      expect(await prisma.externalIdentity.count()).toBe(0);
      // The handler read the refusal and said so: one try, nothing kept as a failure.
      expect((await rows())[0]).toMatchObject({ status: "HANDLED", attempts: 1, userId: null });
      expect(api.calls("sendMessage").map((call) => call.params)).toEqual([
        expect.objectContaining({ chat_id: "5001", text: CLOSED_REPLY }),
      ]);
    });

    it("review Q1: with registration closed a listed messenger makes nobody an account, the delivery is still answered, and a person who came while it was open is still replied to", async () => {
      const channel = await bot(dialect);
      await allowAccountsFrom(dialect);
      chatBotTiming.maxAttempts = 1;
      await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 1, 5001, "/start")));
      await handled(1);
      const known = await prisma.externalIdentity.findUniqueOrThrow({
        where: { provider_subject: { provider: dialect, subject: "5001" } },
      });
      const users = await prisma.user.count();

      await prisma.setting.upsert({
        where: { key: AUTH_REGISTRATION_OPEN_KEY },
        update: { value: false },
        create: {
          key: AUTH_REGISTRATION_OPEN_KEY,
          group: AUTH_SETTINGS_GROUP,
          label: "registration",
          type: "BOOLEAN",
          value: false,
        },
      });

      // A stranger writes: the messenger is answered, and nobody is made.
      const fromStranger = await app.inject(
        delivery(dialect, channel, UPDATES.text(dialect, 2, 6002, "/start")),
      );
      expect(fromStranger.statusCode).toBe(200);
      await handled(2);
      expect(await prisma.user.count()).toBe(users);
      expect(await prisma.externalIdentity.count()).toBe(1);
      expect(await rows()).toContainEqual(
        expect.objectContaining({ updateId: 2n, chatId: "6002", status: "HANDLED", userId: null }),
      );
      // The handler still answers: the stranger is told, once, and is nobody's account.
      expect(greeter.turns[1]).toMatchObject({ subject: "6002" });
      expect(greeter.turns[1]!.userId).toBeUndefined();
      expect(api.calls("sendMessage")[1]!.params).toMatchObject({
        chat_id: "6002",
        text: CLOSED_REPLY,
      });

      // The person who came while it was open is the same account, and is answered.
      await app.inject(delivery(dialect, channel, UPDATES.text(dialect, 3, 5001, "hello")));
      await handled(3);
      expect(await rows()).toContainEqual(
        expect.objectContaining({ updateId: 3n, status: "HANDLED", userId: known.userId }),
      );
      expect(api.calls("sendMessage")).toHaveLength(3);
      expect(api.calls("sendMessage")[2]!.params).toMatchObject({ chat_id: "5001" });
      expect(await prisma.user.count()).toBe(users);
    });

    it("AC7: three updates of one chat delivered together over three connections are handled in order and never two at once, while another chat's is handled at the same time", async () => {
      const channel = await bot(dialect);
      // Long enough for three local deliveries to all be rows before the turn.
      chatBotTiming.orderWindowMs = 400;

      // Each chat's handler waits, inside itself, for the other chat's to
      // have started. Were the two chats handled one after the other, the
      // first would wait out its five seconds and `together` would be false.
      const gate = () => {
        let open!: () => void;
        const opened = new Promise<true>((resolve) => (open = () => resolve(true)));
        return { open, opened };
      };
      const in5001 = gate();
      const in5002 = gate();
      const or5s = (opened: Promise<true>) =>
        Promise.race([opened, new Promise<false>((r) => setTimeout(() => r(false), 5_000))]);
      const together: boolean[] = [];
      greeter.before = async (update) => {
        if (update.chat.id === "5002") {
          in5002.open();
          together.push(await or5s(in5001.opened));
          return;
        }
        if (update.updateId === "101") {
          in5001.open();
          together.push(await or5s(in5002.opened));
        }
        // Long enough that two handlers of one chat would be seen overlapping.
        await new Promise((r) => setTimeout(r, 40));
      };

      const post = (update: unknown) => {
        const request = delivery(dialect, channel, update);
        // One connection each: nothing is kept alive between them.
        return fetch(`${base}${request.url}`, {
          method: "POST",
          headers: { "content-type": "application/json", connection: "close", ...request.headers },
          body: JSON.stringify(update),
        });
      };
      // Out of order on purpose: the highest id is posted first.
      const answers = await Promise.all([
        post(UPDATES.button(dialect, 103, 5001, "c")),
        post(UPDATES.button(dialect, 101, 5001, "a")),
        post(UPDATES.button(dialect, 102, 5001, "b")),
        post(UPDATES.button(dialect, 104, 5002, "x")),
      ]);
      expect(answers.map((res) => res.status)).toEqual([200, 200, 200, 200]);
      await handled(4);

      const mine = greeter.turns.filter((seen) => seen.chatId === "5001");
      expect(mine.map((seen) => seen.updateId)).toEqual(["101", "102", "103"]);
      // On the timestamps the handler recorded: each began after the one
      // before it had ended.
      for (let i = 1; i < mine.length; i++) {
        expect(mine[i]!.startedAt).toBeGreaterThanOrEqual(mine[i - 1]!.endedAt!);
      }
      expect(greeter.mostAtOnce.get("5001")).toBe(1);
      // And the two chats were inside their handlers at the same time.
      expect(together).toEqual([true, true]);
      const theirs = greeter.turns.find((seen) => seen.chatId === "5002")!;
      // The clock agrees, to the millisecond it can tell apart.
      expect(theirs.startedAt).toBeLessThanOrEqual(mine[0]!.endedAt!);
      expect(mine[0]!.startedAt).toBeLessThanOrEqual(theirs.endedAt!);
    });
  });
}

describe("POST /webhooks/chat/{channelId} — a messenger that returns the webhook's secret in a header (Telegram)", () => {
  webhookOf("telegram");
});

describe("POST /webhooks/chat/{channelId}/{proof} — a messenger that returns none, so the secret is the path's last segment (Bale)", () => {
  webhookOf("bale");
});

describe("POST /webhooks/chat/{channelId}/{proof} — the route's log line", () => {
  it("AC5/AC10: the request logger writes the path secret as [redacted]", () => {
    const line = requestLogSerializer({
      method: "POST",
      url: "/webhooks/chat/ch_1/the-secret-segment",
      headers: {},
    });
    expect(line.url).toBe("/webhooks/chat/ch_1/[redacted]");
    expect(JSON.stringify(line)).not.toContain("the-secret-segment");
  });
});

describe("F-546 — an update nobody is composed to take", () => {
  it("🔴 F-546: it is UNHANDLED with the reason, not HANDLED", async () => {
    const channel = await bot("telegram");
    expect(
      (await app.inject(delivery("telegram", channel, UPDATES.text("telegram", 31, 5001, "hi"))))
        .statusCode,
    ).toBe(200);
    // The instance without the module that carries the chat's handler.
    const WITHOUT = composeUnits(selectModules(["wallet", "payments", "chat_bots"]).units);
    await runInComposition(WITHOUT, () =>
      processChatTurnJob({ channelId: channel.id, chatId: "5001" }),
    );
    expect((await rows())[0]).toMatchObject({
      status: "UNHANDLED",
      attempts: 1,
      reason: "no handler is composed for this messenger",
    });
    expect(greeter.turns).toEqual([]);
  });
});
