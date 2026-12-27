import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Job } from "bullmq";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Who the helpdesk tells what (#182 C10, D-011 §7), and the delayed email to
 * a requester.
 *
 * `notify()` is replaced by a recorder: what is proved here is the decision
 * (who, which kinds, which key), not the delivery, which `notify`'s own suites
 * prove. `helpdesk-requester-email.test.ts` sends the email through the real
 * one. The helpdesk queue is the REAL one, on the test's Redis: "one job per
 * conversation" is BullMQ refusing a second job of the same id, and only a
 * real queue says it does. The clock is the test's: the job's handler is
 * called as the worker calls it, never waited for.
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
const helpdeskQueue = new Queue(QueueName.Helpdesk, { connection: createRedisConnection()! });
queues.helpdeskQueue = helpdeskQueue;

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { postMessage } = await import("../../src/services/helpdesk/core/desk-write.service.js");
const { operatorScopeIn } = await import("../../src/services/helpdesk/core/operator-scope.js");
const { setPresence } = await import("../../src/services/helpdesk/core/presence.service.js");
const { assign, claim } = await import("../../src/services/helpdesk/routing/assignment.service.js");
const { raiseRequesterReadState } =
  await import("../../src/repositories/helpdesk/requester.repository.js");
const { openPortalTicket } = await import("../../src/services/helpdesk/requester/opener.js");
const { replyAsRequester } =
  await import("../../src/services/helpdesk/requester/thread.service.js");
const { findTicketOfUser } =
  await import("../../src/repositories/helpdesk/requester.repository.js");
const { ticketFromOrderContact } =
  await import("../../src/services/helpdesk/ticket/intake.service.js");
const { openTicketOnBehalf } =
  await import("../../src/services/helpdesk/ticket/desk-ticket.service.js");
const { runRequesterEmail, ANSWERS_QUOTED } =
  await import("../../src/services/helpdesk/notify/requester-email.js");
const { noticeAppended, requesterEmailJobId, teamNoticeJobId, TEAM_PUSH_WINDOW_MS } =
  await import("../../src/services/helpdesk/notify/dispatcher.js");
const { claimEmailedUpTo } = await import("../../src/repositories/helpdesk/notify.repository.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");
const {
  DESK_MODULES,
  acceptedMember,
  clientId,
  conversation,
  operator,
  organization,
  team,
  ticketOn,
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

/** An organisation, a team, an agent on it, and an account requester's ticket routed to it. */
async function world(requester: "account" | "guest" = "account") {
  const org = await organization();
  const t = await team(org.id);
  const agent = await operator(app, org, ["helpdesk:work"], [t]);
  const user =
    requester === "account"
      ? await prisma.user.create({ data: { email: `req-${clientId()}@x.test` } })
      : null;
  const c = await conversation(org.id, {
    departmentId: t.id,
    ...(user ? { requesterUserId: user.id, requesterEmail: null } : {}),
  });
  if (requester === "guest") {
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { requesterLocale: "fa" },
    });
  }
  await ticketOn(c, "OPEN", 41);
  return { org, t, agent, user, c };
}

/** An agent's public answer, through the desk's own write (the hook under test). */
async function answer(
  agent: { id: string },
  c: { id: string; organizationId: string },
  body: string,
  visibility: "PUBLIC" | "INTERNAL" = "PUBLIC",
) {
  const scope = (await operatorScopeIn(agent.id, c.organizationId))!;
  return postMessage(scope, c.id, { body, visibility, clientMessageId: clientId() });
}

function requesterWrites(c: { id: string }, userId?: string) {
  return appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", ...(userId ? { userId } : {}) },
    body: "Any news?",
    channel: "portal",
  });
}

/** Run the email job as the worker does, by its name. */
function runJob(conversationId: string) {
  return processHelpdeskJob({
    name: "helpdesk.notify-requester",
    data: { conversationId },
  } as Job);
}

async function jobsOf() {
  return helpdeskQueue.getJobs(["delayed", "waiting"]);
}

describe("an agent's public answer (D-011 §7.3)", () => {
  it("pushes to an account at once, without the words, and leaves one delayed email job", async () => {
    const { agent, user, c } = await world();
    await answer(agent, c, "It ships tomorrow.");

    const [push] = sent("helpdesk.reply_waiting");
    expect(push!.options).toMatchObject({
      accounts: user!.id,
      onlyKinds: ["push"],
      collapseKey: `helpdesk.${c.id}`,
      dedupeKey: `reply-push:${c.id}:1`,
    });
    expect(push!.context).toMatchObject({ ticketNumber: "41", subject: "Help" });
    expect(push!.context, "no message body in a push").not.toHaveProperty("replyBody");

    const jobs = await jobsOf();
    expect(jobs.map((j) => j.id)).toEqual([requesterEmailJobId(c.id)]);
    expect(jobs[0]!.name).toBe("helpdesk.notify-requester");
    expect(jobs[0]!.opts).toMatchObject({
      delay: 120_000,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it("sends three answers in one email, quoting no note, and nothing on a second run", async () => {
    const { agent, user, c } = await world();
    await answer(agent, c, "First.");
    await answer(agent, c, "A note the requester must never read.", "INTERNAL");
    await answer(agent, c, "Second.");
    await answer(agent, c, "Third.");

    expect(
      (await jobsOf()).map((j) => j.id),
      "one job for the window",
    ).toEqual([requesterEmailJobId(c.id)]);
    notifyCalls.length = 0;

    await runJob(c.id);
    const emails = sent("helpdesk.reply_waiting");
    expect(emails).toHaveLength(1);
    expect(emails[0]!.options).toMatchObject({
      accounts: user!.id,
      onlyKinds: ["email"],
      dedupeKey: `reply:${c.id}:3`,
    });
    expect(emails[0]!.context.replyBody).toBe("First.\n\nSecond.\n\nThird.");
    expect(JSON.stringify(emails[0])).not.toContain("never read");
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } }))
        .lastEmailedPublicSeq,
    ).toBe(3);

    expect(await runRequesterEmail(c.id)).toEqual({ sent: false, reason: "nothing_new" });
    expect(sent("helpdesk.reply_waiting")).toHaveLength(1);
  });

  it("lets one of two runs over the same answers claim them, and only rises", async () => {
    const { c } = await world();
    expect(await claimEmailedUpTo(c.id, 3)).toBe(true);
    expect(await claimEmailedUpTo(c.id, 3), "the second run over the same answers").toBe(false);
    expect(await claimEmailedUpTo(c.id, 2), "never back down").toBe(false);
    expect(await claimEmailedUpTo(c.id, 4)).toBe(true);
  });

  it("quotes the newest three of more, and marks every one of them told", async () => {
    const { agent, c } = await world();
    for (const body of ["one", "two", "three", "four"]) await answer(agent, c, body);
    notifyCalls.length = 0;
    expect(await runRequesterEmail(c.id)).toEqual({
      sent: true,
      upToPublicSeq: 4,
      quoted: ANSWERS_QUOTED,
    });
    expect(sent("helpdesk.reply_waiting")[0]!.context.replyBody).toBe("two\n\nthree\n\nfour");
  });

  it("sends nothing when the requester's delivered receipt already covers the answers", async () => {
    const { agent, c } = await world();
    await answer(agent, c, "First.");
    await answer(agent, c, "Second.");
    await raiseRequesterReadState(c.id, 2);
    notifyCalls.length = 0;

    expect(await runRequesterEmail(c.id)).toEqual({ sent: false, reason: "nothing_new" });
    expect(sent("helpdesk.reply_waiting")).toEqual([]);
  });

  it("tells only what the receipt does not cover", async () => {
    const { agent, c } = await world();
    await answer(agent, c, "Read already.");
    await raiseRequesterReadState(c.id, 1);
    await answer(agent, c, "Not read yet.");
    notifyCalls.length = 0;
    await runRequesterEmail(c.id);
    expect(sent("helpdesk.reply_waiting")[0]!.context.replyBody).toBe("Not read yet.");
  });

  it("emails a guest at the conversation's address in their language, and pushes nothing", async () => {
    const { agent, c } = await world("guest");
    await answer(agent, c, "It ships tomorrow.");
    expect(sent("helpdesk.reply_waiting"), "a guest has no devices").toEqual([]);
    await runRequesterEmail(c.id);
    expect(sent("helpdesk.reply_waiting"), "the account's event is not a guest's").toEqual([]);
    const [email] = sent("helpdesk.reply_waiting_guest");
    expect(email!.options).toMatchObject({
      onlyKinds: ["email"],
      anonymous: { address: c.requesterEmail, locale: "fa", originId: c.id },
    });
    expect(email!.options).not.toHaveProperty("accounts");
    expect(email!.context.ticketUrl).toMatch(/\/support\/t#[A-Za-z0-9_-]{40,}$/);
    expect(email!.context.linkDays).toBe("30");
  });

  it("tells a requester who answered as the agent nothing, now or later", async () => {
    const { org, t, c } = await world();
    const staff = await operator(app, org, ["helpdesk:work"], [t]);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { requesterUserId: staff.id },
    });
    await answer(staff, c, "Testing my own desk.");
    expect(sent("helpdesk.reply_waiting")).toEqual([]);
    expect(await jobsOf()).toEqual([]);
  });

  it("tells the requester of an operator's public opening message, and of no opening note", async () => {
    const { org, agent, user } = await world();
    await acceptedMember(org.id, user!.id);
    const scope = (await operatorScopeIn(agent.id, org.id))!;
    const opened = await openTicketOnBehalf(scope, {
      requester: { userId: user!.id },
      subject: "Your call",
      body: "As we said on the phone.",
      visibility: "PUBLIC",
      clientMessageId: clientId(),
    });
    expect(sent("helpdesk.reply_waiting")[0]!.options).toMatchObject({
      accounts: user!.id,
      onlyKinds: ["push"],
    });
    const emails = async () =>
      (await jobsOf()).filter((j) => j.name === "helpdesk.notify-requester").map((j) => j.id);
    expect(await emails()).toEqual([requesterEmailJobId(opened.conversationId)]);

    notifyCalls.length = 0;
    await helpdeskQueue.obliterate({ force: true });
    await openTicketOnBehalf(scope, {
      requester: { userId: user!.id },
      subject: "Internal",
      body: "Logged for the record.",
      visibility: "INTERNAL",
      clientMessageId: clientId(),
    });
    expect(notifyCalls).toEqual([]);
    expect(await emails()).toEqual([]);
  });

  it("tells nobody of a note, and enqueues nothing", async () => {
    const { agent, c } = await world();
    await answer(agent, c, "Internal only.", "INTERNAL");
    expect(notifyCalls).toEqual([]);
    expect(await jobsOf()).toEqual([]);
  });

  it("waits what the organisation set, zero included", async () => {
    const { org, agent, c } = await world();
    await prisma.setting.upsert({
      where: { key: "helpdesk_email_delay_seconds" },
      create: {
        key: "helpdesk_email_delay_seconds",
        group: "helpdesk",
        label: "D",
        type: "NUMBER",
        value: 120,
      },
      update: {},
    });
    await prisma.organizationSetting.create({
      data: { organizationId: org.id, key: "helpdesk_email_delay_seconds", value: 0 },
    });
    await answer(agent, c, "At once.");
    const [job] = await helpdeskQueue.getJobs(["waiting", "delayed"]);
    expect(job!.opts.delay ?? 0).toBe(0);
  });

  it("takes an answer written while the job ran in a follow-up job of its own", async () => {
    const { agent, c } = await world();
    await answer(agent, c, "First.");
    await helpdeskQueue.obliterate({ force: true });
    // The answer commits between the job's read and its end: its own enqueue
    // found the job still active and was ignored under the same id.
    onNotify.hook = async (event) => {
      onNotify.hook = null;
      if (event !== "helpdesk.reply_waiting") return;
      await appendMessage({
        conversationId: c.id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author: { type: "AGENT", userId: agent.id },
        body: "Second, while the first was going out.",
        channel: "panel",
      });
    };
    await runRequesterEmail(c.id);
    const ids = (await jobsOf()).map((j) => j.id).sort();
    expect(ids).toContain(`${requesterEmailJobId(c.id)}-2`);
  });

  it("never throws into the write it follows: a notice that cannot be decided is logged", async () => {
    await expect(
      noticeAppended({
        id: "m",
        conversationId: "no-such-conversation",
        visibility: "PUBLIC",
        kind: "TEXT",
        authorType: "AGENT",
        authorUserId: "x",
        publicSeq: 1,
      } as never),
    ).resolves.toBeUndefined();
  });
});

describe("a requester's message (D-011 §7.3)", () => {
  it("tells the assignee, unless they are attending the conversation", async () => {
    const { org, t, user, c } = await world();
    const owner = await operator(app, org, ["helpdesk:work"], [t]);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: owner.id },
    });

    await requesterWrites(c, user!.id);
    const [told] = sent("helpdesk.requester_replied");
    expect(told!.options).toMatchObject({
      accounts: [owner.id],
      dedupeKey: `requester-replied:${c.id}:1`,
      collapseKey: `helpdesk.${c.id}`,
    });

    notifyCalls.length = 0;
    await setPresence(c, owner.id, "viewing");
    await requesterWrites(c, user!.id);
    expect(sent("helpdesk.requester_replied"), "the socket is enough").toEqual([]);
  });

  it("tells an unowned ticket's team from a job, only those who can work it", async () => {
    const { org, t, agent, user, c } = await world();
    const colleague = await operator(app, org, ["helpdesk:work"], [t]);
    const reader = await operator(app, org, ["helpdesk:reports"], [t]);
    const elsewhere = await operator(app, org, ["helpdesk:work"], [await team(org.id)]);

    const { message: written } = await requesterWrites(c, user!.id);
    // The request only enqueues: no member's scope is read inside it.
    expect(sent("helpdesk.requester_replied"), "nobody is told inside the request").toEqual([]);
    const jobs = await jobsOf();
    expect(jobs.map((j) => [j.name, j.id])).toEqual([
      ["helpdesk.notify-team", teamNoticeJobId(c.id, written.publicSeq!)],
    ]);
    expect(jobs[0]!.opts).toMatchObject({ removeOnComplete: true, removeOnFail: true });

    await processHelpdeskJob(jobs[0]!);
    const [told] = sent("helpdesk.requester_replied");
    const accounts = (told!.options.accounts as string[]).sort();
    expect(accounts).toEqual([agent.id, colleague.id].sort());
    expect(accounts).not.toContain(reader.id);
    expect(accounts).not.toContain(elsewhere.id);
    expect(told!.options.dedupeKey).toBe(
      `requester-replied:${c.id}:t${(jobs[0]!.data as { window: number }).window}`,
    );
  });

  it("tells the team once a minute: every message of one minute shares one key", async () => {
    const { user, c } = await world();
    const minute = Math.floor(Date.UTC(2027, 0, 12, 10, 0, 0) / TEAM_PUSH_WINDOW_MS);
    const at = (ms: number) => new Date(minute * TEAM_PUSH_WINDOW_MS + ms);
    // Written through the append (which enqueues at the real clock), then
    // noticed again at a clock the test sets; a job id is one per message, so
    // the second enqueue of the same message is a no-op and the jobs are
    // obliterated between the two.
    const messages = [];
    for (let i = 0; i < 3; i += 1) messages.push((await requesterWrites(c, user!.id)).message);
    await helpdeskQueue.obliterate({ force: true });
    await noticeAppended(messages[0]!, at(1_000));
    await noticeAppended(messages[1]!, at(59_000));
    await noticeAppended(messages[2]!, at(61_000));

    const jobs = (await jobsOf()).sort(
      (x, y) => (x.data as { seq: number }).seq - (y.data as { seq: number }).seq,
    );
    expect(jobs.map((j) => j.id)).toEqual(messages.map((m) => teamNoticeJobId(c.id, m.publicSeq!)));
    for (const job of jobs) await processHelpdeskJob(job);
    const keys = sent("helpdesk.requester_replied").map((call) => call.options.dedupeKey);
    expect(keys).toEqual([
      `requester-replied:${c.id}:t${minute}`,
      `requester-replied:${c.id}:t${minute}`,
      `requester-replied:${c.id}:t${minute + 1}`,
    ]);
  });

  it("tells the team of a ticket taken meanwhile nothing, from the job", async () => {
    const { org, t, user, c } = await world();
    const taker = await operator(app, org, ["helpdesk:work"], [t]);
    await requesterWrites(c, user!.id);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: taker.id },
    });
    for (const job of await jobsOf()) await processHelpdeskJob(job);
    expect(sent("helpdesk.requester_replied")).toEqual([]);
  });

  it("tells the assignee of a reply through the requester's own route", async () => {
    const { org, t, user, c } = await world();
    const owner = await operator(app, org, ["helpdesk:work"], [t]);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: owner.id },
    });
    const row = (await findTicketOfUser(user!.id, c.id))!;
    await replyAsRequester(
      row,
      { type: "REQUESTER", userId: user!.id },
      { body: "Still waiting.", clientMessageId: clientId() },
      "portal",
    );
    expect(sent("helpdesk.requester_replied").map((call) => call.options.accounts)).toEqual([
      [owner.id],
    ]);
  });

  it("never tells the actor of their own message", async () => {
    const { org, t, c } = await world();
    const staff = await operator(app, org, ["helpdesk:work"], [t]);
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: staff.id },
    });
    await requesterWrites(c, staff.id);
    expect(sent("helpdesk.requester_replied")).toEqual([]);
  });

  it("enqueues no requester email for the requester's own message", async () => {
    const { user, c } = await world();
    await requesterWrites(c, user!.id);
    expect((await jobsOf()).filter((j) => j.name === "helpdesk.notify-requester")).toEqual([]);
    expect(sent("helpdesk.reply_waiting")).toEqual([]);
  });
});

describe("an assignment (D-011 §7.3)", () => {
  it("tells the new assignee when somebody else assigns it", async () => {
    const { org, t, c } = await world();
    const lead = await operator(app, org, ["helpdesk:work", "helpdesk:assign"], [t]);
    const owner = await operator(app, org, ["helpdesk:work"], [t]);
    await assign(undefined, c.id, { assigneeId: owner.id, by: { userId: lead.id } });

    const [told] = sent("helpdesk.assigned");
    expect(told!.options).toMatchObject({ accounts: [owner.id] });
    expect(told!.options.dedupeKey).toMatch(new RegExp(`^assigned:${c.id}:`));
    expect(told!.context).toMatchObject({ ticketNumber: "41", conversationId: c.id });
  });

  it("tells routing's assignee too, but nobody who took it themselves", async () => {
    const { agent, c } = await world();
    await claim(undefined, c.id, { by: { userId: agent.id } });
    expect(sent("helpdesk.assigned"), "a claim is the actor's own").toEqual([]);

    const { org, t, c: other } = await world();
    const owner = await operator(app, org, ["helpdesk:work"], [t]);
    await assign(undefined, other.id, {
      assigneeId: owner.id,
      by: "system",
      onlyIfUnassigned: true,
    });
    expect(sent("helpdesk.assigned").map((call) => call.options.accounts)).toEqual([[owner.id]]);
  });

  it("tells nobody who is attending the conversation already", async () => {
    const { org, t, c } = await world();
    const lead = await operator(app, org, ["helpdesk:work", "helpdesk:assign"], [t]);
    const owner = await operator(app, org, ["helpdesk:work"], [t]);
    await setPresence(c, owner.id, "viewing");
    await assign(undefined, c.id, { assigneeId: owner.id, by: { userId: lead.id } });
    expect(sent("helpdesk.assigned")).toEqual([]);
  });
});

describe("a new ticket (D-011 §7.3)", () => {
  it("acknowledges an account's ticket in its inbox, once", async () => {
    const org = await organization();
    const user = await prisma.user.create({ data: { email: `req-${clientId()}@x.test` } });
    const key = clientId();
    const opening = {
      conversation: {
        organizationId: org.id,
        requesterUserId: user.id,
        requesterName: "Sara",
        requesterEmail: null,
        requesterPhone: null,
        requesterLocale: "en",
      },
      author: { type: "REQUESTER" as const, userId: user.id },
      subject: "Broken lid",
      body: "The lid is broken.",
      clientMessageId: key,
    };
    const opened = await openPortalTicket(opening);
    expect(opened.kind).toBe("opened");
    await openPortalTicket(opening);

    const acks = sent("helpdesk.ticket_received");
    expect(acks).toHaveLength(1);
    expect(acks[0]!.options).toMatchObject({
      accounts: user.id,
      onlyKinds: ["inbox"],
      dedupeKey: `ticket-received:${opened.conversationId}`,
    });
    expect(acks[0]!.context).toMatchObject({ subject: "Broken lid", ticketNumber: "1" });
    expect(sent("helpdesk.requester_replied"), "nobody is assigned, nor routed").toEqual([]);
  });

  it("acknowledges an order's contact ticket in the buyer's inbox", async () => {
    const org = await organization();
    const user = await prisma.user.create({ data: { email: `req-${clientId()}@x.test` } });
    const opened = await ticketFromOrderContact({
      organizationId: org.id,
      orderId: "order-1",
      requesterUserId: user.id,
      subject: "Late parcel",
      body: "Where is it?",
      clientMessageId: clientId(),
    });
    if (opened.kind !== "opened")
      throw new Error(`the order contact opened nothing: ${opened.kind}`);
    const [ack] = sent("helpdesk.ticket_received");
    expect(ack!.options).toMatchObject({
      accounts: user.id,
      onlyKinds: ["inbox"],
      dedupeKey: `ticket-received:${opened.conversationId}`,
    });
  });
});
