import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * The messages nobody was told about (#340): a request in nobody's queue, a
 * guest who left the chat before the answer, a requester who is looking, and a
 * reopened chat with no team.
 *
 * `notify()` is a recorder and the helpdesk queue a mock: what is proved is who
 * is told what, and when. The widget's and the guest's calls go through the
 * real routes. The email's rendering is `helpdesk-requester-email.test.ts`'s.
 */

const notifyCalls = vi.hoisted(
  () =>
    [] as { event: string; context: Record<string, string>; options: Record<string, unknown> }[],
);
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notifications/notify.js")>()),
  notify: vi.fn(
    (event: string, context: Record<string, string>, options: Record<string, unknown>) => {
      notifyCalls.push({ event, context, options });
      return Promise.resolve({
        accepted: 1,
        duplicates: 0,
        skipped: [],
        notEnqueued: 0,
        failed: 0,
      });
    },
  ),
}));
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const add = (queues.helpdeskQueue as { add: ReturnType<typeof vi.fn> }).add;

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { asUser } = await import("../helpers/actors.js");
const { resetRecipientCounts } = await import("../helpers/recipient-counts.js");
const { createRedisConnection } = await import("../../src/lib/queue/connection.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { postMessage } = await import("../../src/services/helpdesk/core/desk-write.service.js");
const { operatorScopeIn } = await import("../../src/services/helpdesk/core/operator-scope.js");
const { openPortalTicket } = await import("../../src/services/helpdesk/requester/opener.js");
const { openTicketOnBehalf } =
  await import("../../src/services/helpdesk/ticket/desk-ticket.service.js");
const { convertWaitingChat } = await import("../../src/services/helpdesk/chat/offline.service.js");
const { runTeamNotice } = await import("../../src/services/helpdesk/notify/dispatcher.js");
const { runChatNotice } = await import("../../src/services/helpdesk/notify/chat.js");
const { runRequesterEmail } = await import("../../src/services/helpdesk/notify/requester-email.js");
const { REQUESTER_ONLINE_SECONDS, requesterOnlineKey } =
  await import("../../src/services/helpdesk/notify/attention.js");
const { presenceKey } = await import("../../src/services/helpdesk/routing/presence.service.js");
const { resetWidgetCachesForTests } =
  await import("../../src/services/helpdesk/chat/widget-page.service.js");
const { base, openChat, visitorOf, widget, widgetCall } =
  await import("../helpers/helpdesk-widget.js");
const {
  DESK_MODULES,
  clientId,
  conversation,
  operator,
  organization,
  stored,
  team,
  ticketOn,
  unroutedToLeads,
} = await import("../helpers/helpdesk-desk.js");

const redis = createRedisConnection()!;
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await redis.quit();
  await app?.close();
});
beforeEach(async () => {
  await resetRecipientCounts();
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  await setFeature("helpdesk_tickets", true);
  resetWidgetCachesForTests();
  notifyCalls.length = 0;
  add.mockClear();
});

const sent = (event: string) => notifyCalls.filter((call) => call.event === event);
const jobs = (name: string) =>
  add.mock.calls.filter((call) => call[0] === name).map((call) => call[1] as never);
const UNROUTED = "helpdesk.unrouted_waiting";
const GUEST_CHAT = "helpdesk.chat_reply_waiting_guest";

/** Run the asked-for fan-outs as the worker does. */
async function runTeamJobs() {
  for (const job of jobs("helpdesk.notify-team")) await runTeamNotice(job);
}

function requesterWrites(c: { id: string }, body = "Any news?") {
  return appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER" },
    body,
    channel: "portal",
  });
}

async function answer(agent: { id: string }, c: { id: string }, body = "We found your parcel.") {
  const { organizationId } = await stored(c.id);
  const scope = (await operatorScopeIn(agent.id, organizationId))!;
  await postMessage(scope, c.id, { body, visibility: "PUBLIC", clientMessageId: clientId() });
}

describe("a request with no team and no owner", () => {
  async function unrouted() {
    const org = await organization();
    const assigner = await operator(app, org, ["helpdesk:work", "helpdesk:assign"]);
    const worker = await operator(app, org, ["helpdesk:work"]);
    const c = await conversation(org.id);
    await ticketOn(c, "OPEN", 41);
    return { org, assigner, worker, c };
  }

  it("tells whoever may assign it in its organisation, and nobody else", async () => {
    const { assigner, c } = await unrouted();
    await operator(app, await organization(), ["helpdesk:work", "helpdesk:assign"]);
    await requesterWrites(c);
    expect(notifyCalls, "nothing is decided inside the request").toEqual([]);
    await runTeamJobs();

    const told = sent(UNROUTED);
    expect(told.map((t) => [t.options.onlyKinds, t.options.accounts])).toEqual([
      [["inbox"], [assigner.id]],
      [["push"], [assigner.id]],
    ]);
    expect(told[0]!.context).toMatchObject({ ticketNumber: "41", conversationId: c.id });
    expect(JSON.stringify(told), "the message's words are not in it").not.toContain("Any news?");
  });

  it("groups: one inbox row for the request, one push a minute", async () => {
    const { c } = await unrouted();
    await requesterWrites(c, "one");
    await requesterWrites(c, "two");
    const [first, second] = jobs("helpdesk.notify-team") as unknown as { window: number }[];
    const window = first!.window;
    await runTeamNotice(first as never);
    await runTeamNotice({ ...(second as object), window } as never);
    await runTeamNotice({ ...(second as object), window: window + 1 } as never);
    const keys = (kind: string) =>
      sent(UNROUTED)
        .filter((t) => (t.options.onlyKinds as string[])[0] === kind)
        .map((t) => t.options.dedupeKey);
    expect(new Set(keys("inbox"))).toEqual(new Set([`unrouted:${c.id}`]));
    expect(keys("push")).toEqual([
      `unrouted:${c.id}:t${window}`,
      `unrouted:${c.id}:t${window}`,
      `unrouted:${c.id}:t${window + 1}`,
    ]);
  });

  it("leaves out an assigner who may not see unrouted requests, and one looking at it", async () => {
    const { org, c } = await unrouted();
    const t = await team(org.id);
    const lead = await operator(app, org, ["helpdesk:work", "helpdesk:assign"], [t], {
      lead: true,
    });
    await unroutedToLeads(org.id);
    await requesterWrites(c);
    await runTeamJobs();
    expect(sent(UNROUTED)[0]!.options.accounts).toEqual([lead.id]);
  });

  it("is told of a new request too, but never to the assigner who opened it", async () => {
    const { org, assigner } = await unrouted();
    const other = await operator(app, org, ["helpdesk:work", "helpdesk:assign"]);
    const opened = await openPortalTicket({
      conversation: {
        organizationId: org.id,
        requesterUserId: assigner.id,
        requesterName: "Sara",
        requesterEmail: null,
        requesterPhone: null,
        requesterLocale: "en",
      },
      author: { type: "REQUESTER", userId: assigner.id },
      subject: "Broken lid",
      body: "The lid is broken.",
      clientMessageId: clientId(),
    });
    await runTeamJobs();
    expect(sent(UNROUTED).map((t) => t.options.accounts)).toEqual([[other.id], [other.id]]);
    expect(sent(UNROUTED)[0]!.context.conversationId).toBe(opened.conversationId);
  });

  it("tells nobody once it has an owner", async () => {
    const { assigner, c } = await unrouted();
    await requesterWrites(c);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: assigner.id },
    });
    await runTeamJobs();
    expect(sent(UNROUTED)).toEqual([]);
  });
});

describe("a new ticket that already has a team", () => {
  const REPLIED = "helpdesk.requester_replied";

  async function teamed() {
    const org = await organization();
    const t = await team(org.id);
    const opener = await operator(app, org, ["helpdesk:work"], [t]);
    const colleague = await operator(app, org, ["helpdesk:work"], [t]);
    await operator(app, org, ["helpdesk:work"], [await team(org.id)]);
    return { org, t, opener, colleague };
  }

  it("tells that team at once when an operator opens it, and never the operator", async () => {
    const { org, t, opener, colleague } = await teamed();
    const scope = (await operatorScopeIn(opener.id, org.id))!;
    const { conversationId } = await openTicketOnBehalf(scope, {
      requester: { email: `guest.${randomUUID()}@example.test` },
      subject: "Broken lid",
      body: "The lid is broken.",
      visibility: "INTERNAL",
      departmentId: t.id,
      clientMessageId: clientId(),
    });
    const [job] = jobs("helpdesk.notify-team") as unknown as { window: number }[];
    await runTeamJobs();
    expect(sent(REPLIED).map((call) => call.options)).toMatchObject([
      {
        accounts: [colleague.id],
        dedupeKey: `requester-replied:${conversationId}:t${job!.window}`,
      },
    ]);
    expect(sent(UNROUTED)).toEqual([]);
  });

  it("tells the whole team when a waiting chat nobody took becomes one", async () => {
    const { org, t, opener, colleague } = await teamed();
    const w = await widget(org.id);
    const v = await visitorOf(app, w);
    const { conversation: chat } = await openChat(app, w, { token: v.token });
    await prisma.helpdeskConversation.update({
      where: { id: chat.id },
      data: { departmentId: t.id },
    });
    add.mockClear();
    expect((await convertWaitingChat(chat.id, "nobody_available")).kind).toBe("converted");
    await runTeamJobs();
    expect(sent(REPLIED).map((call) => [...(call.options.accounts as string[])].sort())).toEqual([
      [opener.id, colleague.id].sort(),
    ]);
  });
});

/** A guest's chat opened through the widget with their address, and an agent serving it. */
async function guestChat(widgetOver: Parameters<typeof widget>[1] = {}) {
  const org = await organization();
  const t = await team(org.id);
  const agent = await operator(app, org, ["helpdesk:work"], [t]);
  const w = await widget(org.id, widgetOver);
  const v = await visitorOf(app, w);
  const opened = await openChat(app, w, { token: v.token });
  const id = opened.conversation.id;
  await prisma.helpdeskConversation.update({
    where: { id },
    data: { requesterEmail: `guest.${randomUUID()}@example.test`, assigneeId: agent.id },
  });
  await prisma.helpdeskChatSession.updateMany({
    where: { conversationId: id },
    data: { state: "ACTIVE", agentId: agent.id, acceptedAt: new Date() },
  });
  add.mockClear();
  return { org, t, agent, w, v, id };
}

type GuestChat = Awaited<ReturnType<typeof guestChat>>;

const receipt = (chat: GuestChat, readSeq: number) =>
  widgetCall(
    app,
    "POST",
    `${base(chat.w)}/conversations/${chat.id}/receipts`,
    { token: chat.v.token },
    { readSeq, deliveredSeq: readSeq },
  );
const gone = (id: string) => redis.del(requesterOnlineKey(id));

describe("a guest who left the chat before the answer", () => {
  it("gets one email per absence, with a link and never the words", async () => {
    const chat = await guestChat();
    await answer(chat.agent, chat);
    expect(jobs("helpdesk.notify-chat"), "a guest has no device to push to").toEqual([]);
    expect(jobs("helpdesk.notify-requester")).toEqual([{ conversationId: chat.id }]);

    expect(await runRequesterEmail(chat.id)).toMatchObject({ sent: true });
    const [mail] = sent(GUEST_CHAT);
    expect(mail!.options.anonymous).toMatchObject({
      address: (await stored(chat.id)).requesterEmail,
    });
    expect(mail!.context.chatUrl).toMatch(/\/support\/t#[\w-]{40,}$/);
    expect(JSON.stringify(mail), "the words went to an unproved address").not.toContain("parcel");

    // More answers, still away: told of this absence already.
    await answer(chat.agent, chat, "Are you there?");
    expect(await runRequesterEmail(chat.id)).toEqual({ sent: false, reason: "told_this_absence" });

    // Back, then away again: a new absence.
    expect((await receipt(chat, 99)).statusCode).toBe(200);
    await gone(chat.id);
    await answer(chat.agent, chat, "One more thing.");
    expect(await runRequesterEmail(chat.id)).toMatchObject({ sent: true });
    expect(sent(GUEST_CHAT)).toHaveLength(2);
  });

  it("waits while they have the chat open, and asks again", async () => {
    const chat = await guestChat();
    expect((await receipt(chat, 1)).statusCode).toBe(200);
    await answer(chat.agent, chat);
    add.mockClear();
    expect(await runRequesterEmail(chat.id)).toEqual({ sent: false, reason: "looking" });
    expect(sent(GUEST_CHAT)).toEqual([]);
    const [again] = add.mock.calls;
    expect(again![1]).toEqual({ conversationId: chat.id });
    expect((again![2] as { delay: number }).delay).toBeGreaterThanOrEqual(
      REQUESTER_ONLINE_SECONDS * 1000,
    );
    await gone(chat.id);
    expect(await runRequesterEmail(chat.id)).toMatchObject({ sent: true });
  });

  it("is held to the tickets switch, and not to the strangers' five a day", async () => {
    const chat = await guestChat();
    await answer(chat.agent, chat);
    await setFeature("helpdesk_tickets", false);
    expect(await runRequesterEmail(chat.id)).toEqual({ sent: false, reason: "tickets_off" });
    await setFeature("helpdesk_tickets", true);

    const email = (await stored(chat.id)).requesterEmail!;
    const { spendRecipient } =
      await import("../../src/services/helpdesk/notify/recipient-limit.js");
    for (let i = 0; i < 5; i += 1) await spendRecipient(email);
    expect(await runRequesterEmail(chat.id)).toMatchObject({ sent: true });
  });

  it("with no address left, asks for an email that is never sent", async () => {
    const chat = await guestChat();
    await prisma.helpdeskConversation.update({
      where: { id: chat.id },
      data: { requesterEmail: null },
    });
    await answer(chat.agent, chat);
    expect(await runRequesterEmail(chat.id)).toEqual({ sent: false, reason: "no_address" });
  });
});

describe("the link of a guest's chat, through the guest's routes", () => {
  async function linked() {
    const chat = await guestChat();
    await answer(chat.agent, chat);
    await runRequesterEmail(chat.id);
    const token = new URL(sent(GUEST_CHAT)[0]!.context.chatUrl!).hash.slice(1);
    const call = (method: "GET" | "POST", path: string, payload?: object) =>
      app.inject({
        method,
        url: `/helpdesk/guest/tickets/current${path}`,
        headers: { "x-helpdesk-guest": token },
        ...(payload ? { payload } : {}),
      });
    const say = (body = "I am back", clientMessageId = randomUUID()) =>
      call("POST", "/messages", { body, clientMessageId });
    return { chat, call, say };
  }

  it("shows the chat and its messages, and takes a receipt", async () => {
    const { chat, call } = await linked();
    const view = await call("GET", "");
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json()).toMatchObject({
      kind: "chat",
      id: chat.id,
      number: null,
      subject: null,
      status: "open",
      followUpOf: null,
      followUps: [],
    });
    const thread = await call("GET", "/messages");
    expect(thread.body).toContain("We found your parcel.");
    expect((await call("POST", "/receipts", { readSeq: 2 })).statusCode).toBe(200);
    expect(await redis.exists(requesterOnlineKey(chat.id))).toBe(1);
  });

  it("carries the guest's answer into the chat once, to the agent serving it", async () => {
    const { chat, say } = await linked();
    add.mockClear();
    const key = randomUUID();
    const first = await say("I am back", key);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ author: { type: "requester" }, body: "I am back" });
    expect(jobs("helpdesk.notify-chat")).toEqual([{ conversationId: chat.id, side: "agent" }]);
    const again = await say("I am back", key);
    expect([again.statusCode, again.json().id]).toEqual([200, first.json().id]);
    expect(await prisma.helpdeskTicket.count()).toBe(0);
  });

  it("continues an ended chat within its window, and is 409 past it", async () => {
    const { chat, say } = await linked();
    const end = (minutes: number) =>
      prisma.helpdeskChatSession.updateMany({
        where: { conversationId: chat.id },
        data: {
          state: "ENDED",
          endedBy: "agent",
          endedAt: new Date(Date.now() - minutes * 60_000),
        },
      });
    await end(1);
    expect((await say()).statusCode).toBe(201);
    expect(await prisma.helpdeskChatSession.count({ where: { conversationId: chat.id } })).toBe(2);
    await end(61);
    const late = await say();
    expect([late.statusCode, late.json().error.key]).toEqual([409, "helpdesk.chat_ended"]);
  });

  it("🔒 closes with the visitor: revoked or banned, the link is the one 401", async () => {
    const { chat, call, say } = await linked();
    const unknown = await app.inject({
      method: "GET",
      url: "/helpdesk/guest/tickets/current",
      headers: { "x-helpdesk-guest": "x".repeat(43) },
    });
    await prisma.helpdeskVisitor.update({
      where: { id: chat.v.visitorId },
      data: { revokedAt: new Date() },
    });
    const refused = await call("GET", "");
    expect(refused.statusCode).toBe(401);
    expect(refused.json().error.key).toBe(unknown.json().error.key);
    expect((await say()).statusCode).toBe(401);
  });
});

describe("a requester who is looking", () => {
  it("a widget receipt says so for 75 s, one that raises nothing included", async () => {
    const chat = await guestChat();
    await receipt(chat, 1);
    await gone(chat.id);
    expect((await receipt(chat, 1)).statusCode).toBe(200);
    const ttl = await redis.ttl(requesterOnlineKey(chat.id));
    expect(ttl).toBeGreaterThan(REQUESTER_ONLINE_SECONDS - 10);
    expect(ttl).toBeLessThanOrEqual(REQUESTER_ONLINE_SECONDS);
  });

  it("an account reading its ticket is not pushed about the answer, and is once it leaves", async () => {
    const org = await organization();
    const t = await team(org.id);
    const agent = await operator(app, org, ["helpdesk:work"], [t]);
    const me = await asUser(app);
    const c = await conversation(org.id, {
      departmentId: t.id,
      requesterUserId: me.id,
      requesterEmail: null,
    });
    await ticketOn(c, "OPEN", 7);
    const res = await app.inject({
      method: "POST",
      url: `/me/helpdesk/tickets/${c.id}/receipts`,
      headers: { cookie: me.cookie },
      payload: { readSeq: 1 },
    });
    expect(res.statusCode, res.body).toBe(200);
    await answer(agent, c);
    expect(sent("helpdesk.reply_waiting"), "pushed while reading it").toEqual([]);
    expect(jobs("helpdesk.notify-requester"), "the email still follows").toHaveLength(1);
    await gone(c.id);
    await answer(agent, c);
    expect(sent("helpdesk.reply_waiting")).toHaveLength(1);
  });
});

describe("a chat with no team", () => {
  /** A visitor's chat, ended a minute ago, with no team on it. */
  async function endedWithNoTeam(offers: number) {
    const org = await organization();
    const teams = [];
    for (let i = 0; i < offers; i += 1) teams.push(await team(org.id));
    const w = await widget(org.id);
    const v = await visitorOf(app, w);
    const { conversation: c } = await openChat(app, w, { token: v.token });
    expect((await stored(c.id)).departmentId).toBeNull();
    // The widget offers its teams since.
    await prisma.helpdeskWidget.update({
      where: { id: w.id },
      data: { departmentIds: teams.map((t) => t.id) },
    });
    resetWidgetCachesForTests();
    await prisma.helpdeskChatSession.updateMany({
      where: { conversationId: c.id },
      data: { state: "ENDED", endedBy: "requester", endedAt: new Date(Date.now() - 60_000) },
    });
    add.mockClear();
    const res = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations/${c.id}/messages`,
      { token: v.token },
      { body: "one more thing", clientMessageId: randomUUID() },
    );
    expect(res.statusCode, res.body).toBe(201);
    const session = await prisma.helpdeskChatSession.findFirstOrThrow({
      where: { conversationId: c.id, state: { not: "ENDED" } },
    });
    return { org, teams, id: c.id, session };
  }

  it("reopened, goes to the widget's only team and is routed", async () => {
    const { teams, id, session } = await endedWithNoTeam(1);
    expect((await stored(id)).departmentId, "it waited in no team's queue").toBe(teams[0]!.id);
    expect(session).toMatchObject({ state: "QUEUED", departmentId: teams[0]!.id });
    expect(jobs("helpdesk.route")).toEqual([expect.objectContaining({ conversationId: id })]);
  });

  it("reopened where the widget offers several, stays unrouted: nobody chose", async () => {
    const { id, session } = await endedWithNoTeam(2);
    expect((await stored(id)).departmentId).toBeNull();
    expect(session).toMatchObject({ state: "QUEUED", departmentId: null });
  });

  it("waiting, is told to the online operators who may take it, from its first message", async () => {
    const org = await organization();
    const online = await operator(app, org, ["helpdesk:work"]);
    const away = await operator(app, org, ["helpdesk:work"]);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: org.id, userId: online.id, status: "ONLINE" },
    });
    await redis.set(presenceKey(org.id, online.id), String(Date.now()), "EX", 75);
    const w = await widget(org.id);
    const v = await visitorOf(app, w);
    const { conversation: c } = await openChat(app, w, { token: v.token });
    const [job] = jobs("helpdesk.notify-chat");
    expect(job, "the first message told nobody").toEqual({ conversationId: c.id, side: "team" });
    expect(await runChatNotice(job!)).toEqual({ sent: [online.id] });
    expect(sent("helpdesk.chat_waiting")).toHaveLength(1);
    expect(JSON.stringify(notifyCalls)).not.toContain(away.id);
  });
});
