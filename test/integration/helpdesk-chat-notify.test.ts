import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Job } from "bullmq";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Who a live chat's notices reach, and when (#183 D8, D-011 §7).
 *
 * `notify()` is replaced by a recorder: what is proved here is the decision
 * (who, which event, which key, which words), not the delivery, which
 * `helpdesk-chat-notify-delivery.test.ts` proves through the real `notify()`.
 * The helpdesk queue is the REAL one, on the test's Redis: "a burst is one
 * notice" is BullMQ refusing a second job of one id, and only a real queue
 * says it does. Attention, the presence keys and the windows are the real
 * Redis keys. The clock is the test's: a job is run as the worker runs it,
 * with the time it would run at, never waited for.
 */

const notifyCalls = vi.hoisted(
  () =>
    [] as { event: string; context: Record<string, string>; options: Record<string, unknown> }[],
);
const onNotify = vi.hoisted(() => ({ hook: null as null | ((event: string) => Promise<void>) }));
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notifications/notify.js")>()),
  notify: vi.fn(
    async (event: string, context: Record<string, string>, options: Record<string, unknown>) => {
      notifyCalls.push({ event, context, options });
      if (onNotify.hook) await onNotify.hook(event);
      return { accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 };
    },
  ),
}));

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const { Queue } = await import("bullmq");
const { createRedisConnection } = await import("../../src/lib/queue/connection.js");
const { QueueName } = await import("../../src/lib/queue/queue-names.js");
const redis = createRedisConnection()!;
const helpdeskQueue = new Queue(QueueName.Helpdesk, { connection: redis });
queues.helpdeskQueue = helpdeskQueue;

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { postMessage } = await import("../../src/services/helpdesk/core/desk-write.service.js");
const { operatorScopeIn } = await import("../../src/services/helpdesk/core/operator-scope.js");
const { setPresence } = await import("../../src/services/helpdesk/core/presence.service.js");
const { assign, claim } = await import("../../src/services/helpdesk/routing/assignment.service.js");
const { presenceKey } = await import("../../src/services/helpdesk/routing/presence.service.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const {
  CHAT_NOTICE_DELAY_MS,
  CHAT_NOTICE_WINDOW_MS,
  CHAT_WAITING_DELAY_MS,
  chatNoticeJobId,
  runChatNotice,
} = await import("../../src/services/helpdesk/notify/chat.js");
const { requesterOnlineKey } = await import("../../src/services/helpdesk/notify/attention.js");
const { PUSH_PREVIEW_CHARS } = await import("../../src/services/helpdesk/notify/chat-events.js");
const { requesterEmailJobId } = await import("../../src/services/helpdesk/notify/dispatcher.js");
const { runRequesterEmail } = await import("../../src/services/helpdesk/notify/requester-email.js");
const {
  DESK_MODULES,
  clientId,
  conversation,
  liveChat,
  operator,
  organization,
  rootOperator,
  team,
} = await import("../helpers/helpdesk-desk.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await helpdeskQueue.obliterate({ force: true });
  await helpdeskQueue.close();
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await helpdeskQueue.obliterate({ force: true });
  notifyCalls.length = 0;
  onNotify.hook = null;
});

const sent = (event: string) => notifyCalls.filter((call) => call.event === event);
const VISITOR_MESSAGE = "helpdesk.chat_visitor_message";

async function jobsOf() {
  return helpdeskQueue.getJobs(["delayed", "waiting"]);
}

/** Run every waiting chat job as the worker would, at `at`, and drop it. */
async function runChatJobs(at: number) {
  const outcomes = [];
  for (const job of await jobsOf()) {
    if (job.name !== "helpdesk.notify-chat") continue;
    outcomes.push(await runChatNotice(job.data as never, at));
    await job.remove();
  }
  return outcomes;
}

/** An organisation, a team, an agent on it, and a live chat the agent serves. */
async function world(opts: { orgId?: string; served?: boolean } = {}) {
  const org = opts.orgId
    ? await prisma.organization.findUniqueOrThrow({ where: { id: opts.orgId } })
    : await organization();
  const t = await team(org.id);
  const agent = await operator(app, org, ["helpdesk:work"], [t]);
  const user = await prisma.user.create({ data: { email: `req-${clientId()}@x.test` } });
  const served = opts.served ?? true;
  const c = await conversation(org.id, {
    departmentId: t.id,
    channel: "widget",
    requesterUserId: user.id,
    requesterName: "Sara the visitor",
    ...(served ? { assigneeId: agent.id } : {}),
  });
  await liveChat(c, served ? agent.id : null);
  return { org, t, agent, user, c };
}

/** The visitor writes, through the real append (the hook under test). */
function visitorWrites(c: { id: string }, userId: string, body = "Hello, anyone there?") {
  return appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", userId },
    body,
    channel: "widget",
  });
}

/** An agent's public answer, through the desk's own write. */
async function answer(agent: { id: string }, c: { id: string; organizationId: string }) {
  const scope = (await operatorScopeIn(agent.id, c.organizationId))!;
  return postMessage(scope, c.id, {
    body: "We are here.",
    visibility: "PUBLIC",
    clientMessageId: clientId(),
  });
}

/** An operator declared ONLINE and beating in `organizationId`: an effective one. */
async function effective(organizationId: string, userId: string) {
  await prisma.helpdeskAgentProfile.create({
    data: { organizationId, userId, status: "ONLINE" },
  });
  await redis.set(presenceKey(organizationId, userId), String(Date.now()), "EX", 75);
}

/** The instance's answer to `helpdesk_push_preview`. */
async function instancePreview(value: boolean) {
  await prisma.setting.upsert({
    where: { key: "helpdesk_push_preview" },
    create: { key: "helpdesk_push_preview", group: "helpdesk", label: "p", type: "BOOLEAN", value },
    update: { value },
  });
}

describe("the agent serving a chat, of the visitor's messages (D-011 §7.3)", () => {
  it("tells an agent who is not looking once, and one who is viewing it nothing", async () => {
    const { agent, user, c } = await world();
    await visitorWrites(c, user.id);
    // The request only enqueues: nothing is decided inside it.
    expect(notifyCalls, "nobody is told inside the request").toEqual([]);
    const [job] = await jobsOf();
    expect([job!.name, job!.id]).toEqual([
      "helpdesk.notify-chat",
      chatNoticeJobId({ conversationId: c.id, side: "agent" }),
    ]);
    expect(job!.opts.delay).toBe(CHAT_NOTICE_DELAY_MS);

    await processHelpdeskJob(job!);
    await job!.remove();
    const [told] = sent(VISITOR_MESSAGE);
    expect(told!.options).toMatchObject({
      accounts: agent.id,
      collapseKey: `helpdesk.${c.id}`,
      origin: { type: "helpdesk_conversation", id: c.id },
    });
    expect(told!.context).toMatchObject({ count: "1", preview: "", conversationId: c.id });

    // The same agent, now viewing it: a second chat, so no window is in the way.
    const other = await world();
    notifyCalls.length = 0;
    await setPresence(other.c, other.agent.id, "viewing");
    await visitorWrites(other.c, other.user.id);
    const outcomes = await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    expect(sent(VISITOR_MESSAGE), "an agent viewing the chat was notified of it").toEqual([]);
    expect(outcomes).toEqual([{ sent: [], reason: "looking" }]);
  });

  it("drops the notice at send time when the agent started viewing during the wait", async () => {
    const { agent, user, c } = await world();
    await visitorWrites(c, user.id);
    // Not looking when it was asked for; looking by the time it is sent.
    await setPresence(c, agent.id, "viewing");
    const outcomes = await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    expect(
      sent(VISITOR_MESSAGE),
      "a notice that waited was sent to an agent who had opened the chat meanwhile",
    ).toEqual([]);
    expect(outcomes).toEqual([{ sent: [], reason: "looking" }]);
  });

  it("tells a burst of five messages in one notice, and holds a sixth to the window's end", async () => {
    const { agent, user, c } = await world();
    for (let i = 1; i <= 5; i += 1) await visitorWrites(c, user.id, `line ${i}`);
    expect(
      (await jobsOf()).map((j) => j.id),
      "a burst asked for one job",
    ).toEqual([chatNoticeJobId({ conversationId: c.id, side: "agent" })]);

    const t0 = Date.now() + CHAT_NOTICE_DELAY_MS;
    await runChatJobs(t0);
    expect(sent(VISITOR_MESSAGE), "five messages were told as more than one notice").toHaveLength(
      1,
    );
    expect(sent(VISITOR_MESSAGE)[0]!.context.count).toBe("5");

    // A sixth, inside the window: not told now, and not lost.
    await visitorWrites(c, user.id, "line 6");
    const t1 = t0 + 5_000;
    expect(
      await runChatJobs(t1),
      "a second notice to one person on one chat inside its 30 s window",
    ).toEqual([{ sent: [], reason: "deferred" }]);
    expect(sent(VISITOR_MESSAGE), "a second notice inside the window").toHaveLength(1);
    const [later] = await jobsOf();
    const until = t0 + CHAT_NOTICE_WINDOW_MS;
    expect(later!.id).toBe(`${chatNoticeJobId({ conversationId: c.id, side: "agent" })}-${until}`);
    expect(later!.opts.delay).toBe(until - t1);

    // At the window's end, the unread are told together.
    await runChatJobs(until + 1);
    expect(sent(VISITOR_MESSAGE).map((call) => call.context.count)).toEqual(["5", "6"]);
    expect(sent(VISITOR_MESSAGE)[1]!.options.accounts).toBe(agent.id);
  });

  it("tells nothing of messages the agent has read, and nothing to an agent declared OFFLINE", async () => {
    const { agent, user, c } = await world();
    await visitorWrites(c, user.id);
    await prisma.helpdeskReadState.create({
      data: { conversationId: c.id, readerKey: `user:${agent.id}`, userId: agent.id, readSeq: 99 },
    });
    expect(
      await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS),
      "an agent was told of messages they had read",
    ).toEqual([{ sent: [], reason: "nothing_new" }]);

    const other = await world();
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: other.org.id, userId: other.agent.id, status: "OFFLINE" },
    });
    await visitorWrites(other.c, other.user.id);
    expect(
      await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS),
      "an agent declared OFFLINE was pushed",
    ).toEqual([{ sent: [], reason: "not_here" }]);
    expect(sent(VISITOR_MESSAGE)).toEqual([]);
  });

  it("asks again for a message written while its notice was being sent", async () => {
    const { user, c } = await world();
    await visitorWrites(c, user.id, "first");
    // While the notice is sent its job is still in the queue, so the second
    // message's ask is ignored under the same id: the race BullMQ leaves.
    onNotify.hook = async () => {
      onNotify.hook = null;
      await visitorWrites(c, user.id, "second");
    };
    const at = Date.now() + CHAT_NOTICE_DELAY_MS;
    await runChatJobs(at);
    expect(sent(VISITOR_MESSAGE)).toHaveLength(1);
    expect(
      (await jobsOf()).map((j) => j.id),
      "a message written during the send was never told",
    ).toEqual([
      `${chatNoticeJobId({ conversationId: c.id, side: "agent" })}-${at + CHAT_NOTICE_WINDOW_MS}`,
    ]);
  });

  it("never tells a requester who is also the agent of their own words", async () => {
    const { org, t } = await world();
    const self = await operator(app, org, ["helpdesk:work"], [t]);
    const c = await conversation(org.id, {
      departmentId: t.id,
      channel: "widget",
      requesterUserId: self.id,
      assigneeId: self.id,
    });
    await liveChat(c, self.id);
    await visitorWrites(c, self.id);
    expect(
      await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS),
      "an agent was told of their own words",
    ).toEqual([{ sent: [], reason: "looking" }]);
    expect(sent(VISITOR_MESSAGE), "an agent was told of their own words").toEqual([]);
  });

  it("quotes the visitor only with the preview on, bounded, and never by name", async () => {
    const { org, user, c } = await world();
    const long = `${"سلام ".repeat(40)}end`;
    await visitorWrites(c, user.id, long);
    await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    expect(sent(VISITOR_MESSAGE)[0]!.context.preview, "a preview with the setting off").toBe("");

    // The instance allows it and the organisation turns it on.
    await instancePreview(true);
    await prisma.organizationSetting.create({
      data: { organizationId: org.id, key: "helpdesk_push_preview", value: true },
    });
    const other = await world({ orgId: org.id });
    notifyCalls.length = 0;
    await visitorWrites(other.c, other.user.id, long);
    await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    const preview = sent(VISITOR_MESSAGE)[0]!.context.preview!;
    expect([...preview].length, "the preview is longer than its bound").toBeLessThanOrEqual(
      PUSH_PREVIEW_CHARS,
    );
    expect(preview.endsWith("…")).toBe(true);
    expect(long.startsWith(preview.slice(0, -1).trimEnd())).toBe(true);
    expect(Object.values(sent(VISITOR_MESSAGE)[0]!.context).join(" ")).not.toContain("Sara");

    // An organisation cannot turn on what the instance does not allow.
    await instancePreview(false);
    const third = await world({ orgId: org.id });
    notifyCalls.length = 0;
    await visitorWrites(third.c, third.user.id, long);
    await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    expect(sent(VISITOR_MESSAGE)[0]!.context.preview, "the organisation widened the instance").toBe(
      "",
    );
  });
});

describe("a chat assigned (D-011 §7.3)", () => {
  it("tells the new agent at once, and nobody who took it themselves", async () => {
    const { org, t, user, c } = await world({ served: false });
    const lead = await operator(app, org, ["helpdesk:work", "helpdesk:assign"], [t], true);
    const owner = await operator(app, org, ["helpdesk:work"], [t]);
    await assign(undefined, c.id, { assigneeId: owner.id, by: { userId: lead.id } });
    const [told] = sent("helpdesk.chat_assigned");
    expect(told!.options).toMatchObject({ accounts: [owner.id], collapseKey: `helpdesk.${c.id}` });
    expect(told!.context.visitorName).toBe("Sara the visitor");
    expect(sent("helpdesk.assigned"), "a chat told as a ticket").toEqual([]);

    // The assignment opened the agent's window: a message a moment later waits.
    await visitorWrites(c, user.id);
    expect(
      await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS),
      "a message right after the assignment buzzed the agent again inside the window",
    ).toEqual([{ sent: [], reason: "deferred" }]);

    const other = await world({ served: false });
    notifyCalls.length = 0;
    const taker = await operator(app, other.org, ["helpdesk:work"], [other.t]);
    await claim(undefined, other.c.id, { by: { userId: taker.id } });
    expect(sent("helpdesk.chat_assigned"), "an agent told of a chat they took").toEqual([]);
  });
});

describe("a chat waiting in its team (D-011 §7.3)", () => {
  it("tells the team's effective operators after the wait, and nobody once it is taken", async () => {
    const { org, t, agent, user, c } = await world({ served: false });
    const absent = await operator(app, org, ["helpdesk:work"], [t]);
    const offline = await operator(app, org, ["helpdesk:work"], [t]);
    await effective(org.id, agent.id);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: org.id, userId: offline.id, status: "OFFLINE" },
    });
    await redis.set(presenceKey(org.id, offline.id), String(Date.now()), "EX", 75);

    await visitorWrites(c, user.id);
    const [job] = await jobsOf();
    expect(job!.id).toBe(chatNoticeJobId({ conversationId: c.id, side: "team" }));
    expect(job!.opts.delay).toBe(CHAT_WAITING_DELAY_MS);
    await runChatJobs(Date.now() + CHAT_WAITING_DELAY_MS);
    const [told] = sent("helpdesk.chat_waiting");
    expect(told!.options.accounts, "only the ONLINE, present operator").toEqual([agent.id]);
    expect(told!.options.accounts).not.toContain(absent.id);

    // Taken before the wait ended: nobody is told.
    const other = await world({ served: false });
    await effective(other.org.id, other.agent.id);
    notifyCalls.length = 0;
    await visitorWrites(other.c, other.user.id);
    await prisma.helpdeskConversation.update({
      where: { id: other.c.id },
      data: { assigneeId: other.agent.id },
    });
    expect(
      await runChatJobs(Date.now() + CHAT_WAITING_DELAY_MS),
      "the team was told of a chat taken during the wait",
    ).toEqual([{ sent: [], reason: "not_here" }]);
    expect(sent("helpdesk.chat_waiting")).toEqual([]);
  });

  it("🔒 never tells an operator of another organisation, nor one of an organisation at org_root", async () => {
    const { org, t, agent, user, c } = await world({ served: false });
    const otherOrg = await organization();
    // On this team's member list, but an operator of another organisation only.
    const stranger = await operator(app, otherOrg, ["helpdesk:work"]);
    await prisma.departmentMember.create({ data: { departmentId: t.id, userId: stranger.id } });
    await effective(org.id, agent.id);
    await effective(org.id, stranger.id);
    await visitorWrites(c, user.id);
    await runChatJobs(Date.now() + CHAT_WAITING_DELAY_MS);
    expect(
      sent("helpdesk.chat_waiting")[0]!.options.accounts,
      "another organisation's operator was told of this organisation's chat",
    ).toEqual([agent.id]);

    // The instance's own organisation: its operator is told; an organisation's
    // operator on its team is not, though every account is a member of org_root.
    // `operator()` on this base also mints the role globally, which acting at
    // the root would read: without it the organisation's membership is all
    // this operator holds.
    notifyCalls.length = 0;
    await prisma.roleAssignment.deleteMany({ where: { userId: agent.id } });
    await invalidateUser(agent.id);
    expect(
      await operatorScopeIn(agent.id, org.id),
      "still an operator of their own",
    ).not.toBeNull();
    const rootTeam = await team(ROOT_ORGANIZATION_ID);
    const rootAgent = await rootOperator(app, ["helpdesk:work"]);
    await prisma.departmentMember.create({
      data: { departmentId: rootTeam.id, userId: rootAgent.id },
    });
    await prisma.departmentMember.create({ data: { departmentId: rootTeam.id, userId: agent.id } });
    await effective(ROOT_ORGANIZATION_ID, rootAgent.id);
    await effective(ROOT_ORGANIZATION_ID, agent.id);
    const rootChat = await conversation(ROOT_ORGANIZATION_ID, {
      departmentId: rootTeam.id,
      channel: "widget",
      requesterUserId: user.id,
    });
    await liveChat(rootChat, null);
    await visitorWrites(rootChat, user.id);
    await runChatJobs(Date.now() + CHAT_WAITING_DELAY_MS);
    expect(
      sent("helpdesk.chat_waiting")[0]!.options.accounts,
      "an organisation's operator was told of org_root's chat",
    ).toEqual([rootAgent.id]);
  });
});

describe("the requester, of an agent's answers (D-011 §7.3)", () => {
  it("pushes a signed-in requester after the wait, without the words, and leaves the email job", async () => {
    const { agent, user, c } = await world();
    await answer(agent, c);
    const ids = (await jobsOf()).map((j) => j.id).sort();
    expect(ids).toEqual(
      [
        chatNoticeJobId({ conversationId: c.id, side: "requester" }),
        requesterEmailJobId(c.id),
      ].sort(),
    );
    await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    const [told] = sent("helpdesk.chat_agent_replied");
    expect(told!.options).toMatchObject({ accounts: user.id, onlyKinds: ["push"] });
    expect(told!.context).toMatchObject({ count: "1", replyBody: "" });

    // The delayed email quotes the answer, as an account's.
    notifyCalls.length = 0;
    expect(await runRequesterEmail(c.id)).toMatchObject({ sent: true, quoted: 1 });
    const [email] = sent("helpdesk.chat_agent_replied");
    expect(email!.options).toMatchObject({ accounts: user.id, onlyKinds: ["email"] });
    expect(email!.context.replyBody).toBe("We are here.");
  });

  it("still tells the requester when the agent answered and ended the chat", async () => {
    const { agent, user, c } = await world();
    await answer(agent, c);
    await prisma.helpdeskChatSession.updateMany({
      where: { conversationId: c.id },
      data: { state: "ENDED", endedAt: new Date(), endedBy: "agent" },
    });
    const outcomes = await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    expect(outcomes, "an answer told nobody because the chat ended").toEqual([{ sent: [user.id] }]);
    expect(await runRequesterEmail(c.id), "no email because the chat ended").toMatchObject({
      sent: true,
    });
  });

  it("tells a requester who has the chat open nothing", async () => {
    const { agent, c } = await world();
    await answer(agent, c);
    await redis.set(requesterOnlineKey(c.id), "1", "EX", 75);
    const outcomes = await runChatJobs(Date.now() + CHAT_NOTICE_DELAY_MS);
    expect(outcomes, "a requester with the chat open was pushed").toEqual([
      { sent: [], reason: "looking" },
    ]);
    expect(sent("helpdesk.chat_agent_replied")).toEqual([]);
  });

  it("asks for nothing for a guest's chat: an unproved address is D3's to rule", async () => {
    const org = await organization();
    const t = await team(org.id);
    const agent = await operator(app, org, ["helpdesk:work"], [t]);
    const c = await conversation(org.id, {
      departmentId: t.id,
      assigneeId: agent.id,
      channel: "widget",
    });
    await liveChat(c, agent.id);
    await answer(agent, c);
    expect(await jobsOf(), "a guest's chat asked for a notice to an unproved address").toEqual([]);
    expect(await runRequesterEmail(c.id)).toEqual({ sent: false, reason: "no_address" });
  });
});

describe("a conversation that is not a live chat", () => {
  it("is left to the ticket notices: an ended session asks for no chat notice", async () => {
    const { user, c } = await world();
    await prisma.helpdeskChatSession.updateMany({
      where: { conversationId: c.id },
      data: { state: "ENDED", endedAt: new Date(), endedBy: "agent" },
    });
    await visitorWrites(c, user.id);
    expect(
      (await jobsOf()).filter((j: Job) => j.name === "helpdesk.notify-chat"),
      "a chat notice asked for a chat that has ended",
    ).toEqual([]);
  });
});
