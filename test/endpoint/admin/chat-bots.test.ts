import { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ChatBotUpdateStatus } from "../../../src/generated/prisma/client.js";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asAdmin, asAdminWithout, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { setChatBotTransportForTests } =
  await import("../../../src/services/chat-bots/transport.js");
const { closeChatBotQueue } = await import("../../../src/services/chat-bots/queue.js");
const { ANSWERS, FIXTURE_TOKEN, recordedApi } =
  await import("../../fixtures/chat-bots/recorded.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");

/** The bots at the desk (D11 of #1470). The module is opt-in, so it is named here. */
const api = recordedApi();
let app: FastifyInstance;
let H: { cookie: string };

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet", "payments", "chat_bots"] });
  await app.ready();
}, 60_000);
afterAll(async () => {
  setChatBotTransportForTests(null);
  await closeChatBotQueue();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  api.reset();
  setChatBotTransportForTests(api.transport);
  await setFeature("chat_notifications", true);
  await setFeature("chat_bots", true);
  H = { cookie: (await asAdmin(app, ["notifications:manage"])).cookie };
});

async function bot(): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/admin/notifications/channels",
    headers: H,
    payload: {
      name: `bot ${Math.random()}`,
      type: "CHAT_BOT_API",
      config: { dialect: "telegram", token: FIXTURE_TOKEN },
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { id: string }).id;
}

let sequence = 0;
const update = (
  channelId: string,
  data: { status?: ChatBotUpdateStatus; userId?: string; detail?: object; reason?: string } = {},
) =>
  prisma.chatBotUpdate.create({
    data: {
      channelId,
      updateId: BigInt(++sequence),
      chatId: "chat-of-sara",
      kind: "message",
      payload: { text: "words of a person" },
      receivedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)),
      ...data,
    },
  });

const list = (query = "", headers: { cookie?: string } = H) =>
  app.inject({ method: "GET", url: `/admin/chat-bots/updates${query}`, headers });
const register = (channelId: string, headers: { cookie?: string } = H) =>
  app.inject({
    method: "POST",
    url: `/admin/chat-bots/channels/${channelId}/webhook`,
    headers,
  });
const idsOf = (res: { json: () => unknown }) =>
  (res.json() as { updates: { id: string }[] }).updates.map((row) => row.id);

describe("GET /admin/chat-bots/updates", () => {
  it("S1: newest first, narrowed by channel, by account and by status", async () => {
    const person = await asUser(app);
    const first = await update("one", { status: "HANDLED", userId: person.id });
    const second = await update("one", { status: "KEPT", reason: "no transaction" });
    const third = await update("two", { status: "FAILED" });

    const all = await list();
    expect(all.statusCode, all.body).toBe(200);
    expect(idsOf(all)).toEqual([third.id, second.id, first.id]);
    expect(all.json()).toMatchObject({ total: 3 });
    expect(idsOf(await list("?channelId=one"))).toEqual([second.id, first.id]);
    expect(idsOf(await list("?status=KEPT"))).toEqual([second.id]);
    expect(idsOf(await list(`?userId=${person.id}`))).toEqual([first.id]);
  });

  it("S2: holds a kept payment's detail, and neither what was written nor the chat", async () => {
    const detail = {
      reference: "ref-1",
      amountMinor: 5000,
      currencyCode: "IRR",
      chargeId: "c-1",
      providerChargeId: null,
    };
    const row = await update("one", { status: "KEPT", reason: "no transaction", detail });

    const res = await list();

    expect((res.json() as { updates: unknown[] }).updates[0]).toMatchObject({
      id: row.id,
      updateId: row.updateId.toString(),
      reason: "no transaction",
      detail,
    });
    expect(res.body).not.toContain("words of a person");
    expect(res.body).not.toContain("chat-of-sara");
  });

  it("S3: 403 without the permission, 401 with no session, 400 for a status there is not", async () => {
    const weak = await asAdminWithout(app, "notifications:manage");
    expectError(await list("", { cookie: weak.cookie }), 403);
    expectError(await list("", {}), 401);
    expectError(await list("?status=LOST"), 400);
  });

  it("S4: 404 where the feature is off", async () => {
    await setFeature("chat_bots", false);
    expectError(await list(), 404);
  });
});

describe("the bots are the instance's", () => {
  it("🔴 an operator of another organisation reads no update and rotates no secret", async () => {
    const id = await bot();
    await update(id, { status: "KEPT" });
    const organization = await prisma.organization.create({
      data: { key: "other", name: "Other" },
    });
    const operator = await asOperatorIn(app, organization, ["notifications:manage"]);
    for (const res of [await list("", operator.headers), await register(id, operator.headers)]) {
      expect(expectError(res, 403).key).toBe("chat_bots.bots_are_the_instances");
    }
    expect(api.calls("setWebhook")).toHaveLength(0);
  });
});

describe("POST /admin/chat-bots/channels/{channelId}/webhook", () => {
  it("S5: answers the address, tells the messenger a new secret each time, and says it nowhere else", async () => {
    const id = await bot();
    api.reply("setWebhook", ANSWERS.done());
    const first = await register(id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ channelId: id, dialect: "telegram", proof: "header" });
    expect((first.json() as { url: string }).url).toMatch(new RegExp(`/webhooks/chat/${id}$`));
    api.reply("setWebhook", ANSWERS.done());
    const second = await register(id);

    const secrets = api
      .calls("setWebhook")
      .map((call) => (call.params as { secret_token: string }).secret_token);
    expect(secrets).toHaveLength(2);
    expect(secrets[0]).not.toBe(secrets[1]);
    const stored = JSON.stringify(await prisma.notificationChannel.findMany());
    const audits = await prisma.auditLog.findMany({
      where: { targetId: id, action: AuditAction.NotificationChannelUpdate },
    });
    expect(audits).toHaveLength(2);
    for (const secret of secrets) {
      for (const text of [first.body, second.body, stored, JSON.stringify(audits)]) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it("🔴 S9: of two at once, what the messenger was told last is what the channel keeps", async () => {
    const id = await bot();
    api.reply("setWebhook", ANSWERS.done());
    api.reply("setWebhook", ANSWERS.done());
    const codes = (await Promise.all([register(id), register(id)])).map((res) => res.statusCode);
    expect(codes).toContain(200);
    // Whichever ran together, one lost with the documented 409 or ran after.
    expect(codes.every((code) => code === 200 || code === 409)).toBe(true);
    expect(api.calls("setWebhook")).toHaveLength(codes.filter((code) => code === 200).length);
  });

  it("S6: a channel that is no bot's, and one nobody has, are 404 and nobody is called", async () => {
    const other = await prisma.notificationChannel.create({
      data: { name: "mail", type: "SMTP", config: {} },
    });
    expectError(await register(other.id), 404);
    expectError(await register("nobody-has-this"), 404);
    expect(api.calls("setWebhook")).toHaveLength(0);
  });

  it("S7: a messenger that refuses is 502, and the channel is as it was", async () => {
    const id = await bot();
    const before = await prisma.notificationChannel.findUniqueOrThrow({ where: { id } });
    api.reply("setWebhook", ANSWERS.unauthorised());

    const res = await register(id);

    expect(expectError(res, 502).key).toBe("chat_bots.webhook.refused");
    const after = await prisma.notificationChannel.findUniqueOrThrow({ where: { id } });
    expect(after.config).toEqual(before.config);
  });

  it("🔴 F-547: the secret is stored before the messenger is told, and a refusal puts the OLD secret back", async () => {
    const id = await bot();
    api.reply("setWebhook", ANSWERS.done());
    expect((await register(id)).statusCode).toBe(200);
    const settled = await prisma.notificationChannel.findUniqueOrThrow({ where: { id } });

    // What the channel holds at the moment the messenger is called.
    let heldWhenTold: unknown;
    setChatBotTransportForTests(async (request) => {
      if (request.method.toLowerCase() === "setwebhook") {
        const row = await prisma.notificationChannel.findUniqueOrThrow({ where: { id } });
        heldWhenTold = (row.config as Record<string, unknown>).webhookSecret;
      }
      return api.transport(request);
    });
    api.reply("setWebhook", ANSWERS.unauthorised());
    const res = await register(id);

    expect(expectError(res, 502).key).toBe("chat_bots.webhook.refused");
    // The new secret was already stored when the messenger was asked...
    expect(heldWhenTold).toBeTruthy();
    expect(heldWhenTold).not.toEqual((settled.config as Record<string, unknown>).webhookSecret);
    // ...and the refusal put the previous one back.
    const after = await prisma.notificationChannel.findUniqueOrThrow({ where: { id } });
    expect(after.config).toEqual(settled.config);
  });

  it("🔴 S9 (#341): a messenger that does not answer is 502 with its own key, not a refusal", async () => {
    const id = await bot();
    api.reply("setWebhook", ANSWERS.done());
    expect((await register(id)).statusCode).toBe(200);
    api.reply("setWebhook", () => new Error("socket hang up"));
    const res = await register(id);
    expect(expectError(res, 502).key).toBe("chat_bots.webhook.unanswered");
    expect(res.body).not.toMatch(/secret/i);
  });

  it("S8: 403 without the permission and 401 with no session, and the messenger is not called", async () => {
    const id = await bot();
    const weak = await asAdminWithout(app, "notifications:manage");
    expectError(await register(id, { cookie: weak.cookie }), 403);
    expectError(await register(id, {}), 401);
    expect(api.calls("setWebhook")).toHaveLength(0);
  });
});

describe("POST /admin/chat-bots/updates/{id}/retry and /settle — F-545", () => {
  const act = (action: "retry" | "settle", id: string, headers: { cookie?: string } = H) =>
    app.inject({ method: "POST", url: `/admin/chat-bots/updates/${id}/${action}`, headers });
  const auditOf = (action: string) => prisma.auditLog.findMany({ where: { action } });

  it("🔴 F-545: a FAILED update is tried again, from nothing, and audited", async () => {
    const id = await bot();
    const row = await update(id, { status: "FAILED", reason: "HandlerTimeoutError" });
    await prisma.chatBotUpdate.update({ where: { id: row.id }, data: { attempts: 5 } });

    const res = await act("retry", row.id);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ update: { id: row.id, status: "PENDING", attempts: 0 } });
    const stored = await prisma.chatBotUpdate.findUniqueOrThrow({ where: { id: row.id } });
    expect(stored).toMatchObject({ status: "PENDING", attempts: 0, handledAt: null });
    const audit = await auditOf(AuditAction.ChatBotUpdateRetried);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ targetId: row.id, metadata: { from: "FAILED" } });
    // Asked again: it is waiting now, and is not queued twice.
    expectError(await act("retry", row.id), 409);
    expect(await auditOf(AuditAction.ChatBotUpdateRetried)).toHaveLength(1);
  });

  it("🔴 a retry whose turn cannot be queued leaves the update as it was, to be tried again", async () => {
    const id = await bot();
    const row = await update(id, { status: "FAILED", reason: "HandlerTimeoutError" });
    await prisma.chatBotUpdate.update({ where: { id: row.id }, data: { attempts: 5 } });
    const down = vi.spyOn(Queue.prototype, "add").mockRejectedValueOnce(new Error("no queue"));

    expect((await act("retry", row.id)).statusCode).toBe(500);
    expect(down).toHaveBeenCalledOnce();
    expect(await prisma.chatBotUpdate.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: "FAILED",
      attempts: 5,
      reason: "HandlerTimeoutError",
    });
    down.mockRestore();
    expect((await act("retry", row.id)).statusCode).toBe(200);
  });

  it("🔴 F-545: a KEPT update is settled, once, audited, and then is not looked at again", async () => {
    const id = await bot();
    const row = await update(id, { status: "KEPT", reason: "no transaction" });

    const res = await act("settle", row.id);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ update: { id: row.id, status: "SETTLED" } });
    expect(await auditOf(AuditAction.ChatBotUpdateSettled)).toHaveLength(1);
    expect(expectError(await act("settle", row.id), 409).key).toBe(
      "chat_bots.update.not_settleable",
    );
    expect(expectError(await act("retry", row.id), 409).key).toBe("chat_bots.update.not_retryable");
    const listed = (await list("?status=KEPT")).json() as { updates: unknown[] };
    expect(listed.updates).toHaveLength(0);
    // #349: and it is found among those closed, as an unhandled one is among its own.
    expect(idsOf(await list("?status=SETTLED"))).toEqual([row.id]);
    expect(idsOf(await list("?status=UNHANDLED"))).toEqual([]);
  });

  it("only a failed or kept update: a handled one is 409, a stranger's id 404, and the permission is held", async () => {
    const id = await bot();
    const handled = await update(id, { status: "HANDLED" });
    expectError(await act("retry", handled.id), 409);
    expectError(await act("settle", handled.id), 409);
    expectError(await act("retry", "nobody-has-this"), 404);
    const weak = await asAdminWithout(app, "notifications:manage");
    const kept = await update(id, { status: "KEPT" });
    expectError(await act("settle", kept.id, { cookie: weak.cookie }), 403);
    expectError(await act("settle", kept.id, {}), 401);
    expect((await prisma.chatBotUpdate.findUniqueOrThrow({ where: { id: kept.id } })).status).toBe(
      "KEPT",
    );
  });
});
