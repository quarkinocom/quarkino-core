import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// The conversations whose sweep transaction throws: a row that keeps failing.
const failing = vi.hoisted(() => new Set<string>());
vi.mock("../../src/repositories/helpdesk/chat-lifecycle.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../src/repositories/helpdesk/chat-lifecycle.repository.js")
    >();
  return {
    ...real,
    lockChatConversation: (...args: Parameters<typeof real.lockChatConversation>) => {
      if (failing.has(args[1])) return Promise.reject(new Error("this row keeps failing"));
      return real.lockChatConversation(...args);
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { appendMessage, appendMessageInTransaction } =
  await import("../../src/services/helpdesk/core/message.service.js");
const { endChatByRequester } =
  await import("../../src/services/helpdesk/chat/lifecycle/end.service.js");
const { runChatIdleSweep } =
  await import("../../src/services/helpdesk/chat/lifecycle/idle.service.js");
const { reopenChat } = await import("../../src/services/helpdesk/chat/lifecycle/reopen.service.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");
const { beat } = await import("../../src/services/helpdesk/routing/presence.service.js");
const { DESK_MODULES, conversation, eventsOf, operator, organization, stored, team, ticketOn } =
  await import("../helpers/helpdesk-desk.js");

/**
 * A chat session's life after it was queued (#183 D6, `livechat-technical.md`
 * §4.5): the visitor's end, the idle sweep (warning, end, close past the
 * reopen window), and a reopen on the same conversation. The operator's end,
 * transfer and conversion are proved through their routes, in
 * `test/endpoint/admin/helpdesk/conversation-{end,transfer,convert}.test.ts`.
 *
 * Every race is a rendezvous on the conversation's row lock: the test holds
 * it, starts the racers, waits until Postgres reports them waiting on a lock,
 * and only then lets go.
 */

let app: FastifyInstance;
const add = (queues.helpdeskQueue as { add: ReturnType<typeof vi.fn> }).add;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  add.mockClear();
  failing.clear();
});

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);

type Org = { id: string; key: string };

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  return { a, t, agent };
}

/** An ACTIVE chat served by `agentId`, in which nobody has written for `quietMinutes`. */
async function quietChat(a: Org, departmentId: string, agentId: string, quietMinutes: number) {
  const c = await conversation(a.id, { departmentId, assigneeId: agentId });
  await appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER" },
    body: "hello",
    channel: "widget",
  });
  await prisma.helpdeskConversation.update({
    where: { id: c.id },
    data: { lastRequesterMessageAt: ago(quietMinutes) },
  });
  const session = await prisma.helpdeskChatSession.create({
    data: {
      conversationId: c.id,
      organizationId: a.id,
      departmentId,
      state: "ACTIVE",
      agentId,
      firstSeq: 1,
      queuedAt: ago(quietMinutes),
      acceptedAt: ago(quietMinutes),
    },
  });
  return { c, session };
}

/** An organisation's own answer to a setting; the instance's stays its declared default. */
async function orgSetting(organizationId: string, key: string, value: number, instance: number) {
  await prisma.setting.upsert({
    where: { key },
    create: { key, group: "helpdesk", label: key, type: "NUMBER", value: instance },
    update: {},
  });
  await prisma.organizationSetting.create({ data: { organizationId, key, value } });
}

function sessionOf(id: string) {
  return prisma.helpdeskChatSession.findUniqueOrThrow({ where: { id } });
}

/** Hold the conversation's row lock until `release` is called; resolves once it is held. */
async function holdLock(conversationId: string, inside?: (tx: unknown) => Promise<void>) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held!: () => void;
  const taken = new Promise<void>((resolve) => (held = resolve));
  const holder = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM helpdesk_conversations WHERE id = ${conversationId} FOR UPDATE`;
      if (inside) await inside(tx);
      held();
      await released;
    },
    { timeout: 20_000 },
  );
  await taken;
  return { release, holder };
}

/** Wait until at least `n` backends wait on a lock. */
async function waitersAtLeast(n: number) {
  await vi.waitFor(
    async () => {
      const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
         WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      expect(Number(row!.n)).toBeGreaterThanOrEqual(n);
    },
    { timeout: 10_000, interval: 20 },
  );
}

describe("endChatByRequester — the visitor's End chat", () => {
  it("ends the live session `requester`, tells the thread, and leaves the conversation open", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 1);
    const end = await endChatByRequester(undefined, c.id);
    expect(end).toMatchObject({ by: "requester", missed: true, sessionId: session.id });
    const row = await sessionOf(session.id);
    expect(row).toMatchObject({
      state: "ENDED",
      endedBy: "requester",
      missed: true,
      agentId: agent.id,
    });
    const [ended] = await eventsOf(c.id, "chat_ended");
    expect(ended).toMatchObject({ visibility: "PUBLIC", authorType: "SYSTEM" });
    expect(ended!.event).toMatchObject({ by: "requester", missed: true });
    expect(row.lastSeq).toBe(ended!.seq);
    expect(await stored(c.id)).toMatchObject({ isOpen: true, assigneeId: agent.id });
  });

  it("is not missed once an agent wrote in the session; idempotent on a chat already over", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 1);
    await appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: agent.id },
      body: "Hi, how can I help?",
      channel: "panel",
    });
    await endChatByRequester(undefined, c.id);
    expect((await sessionOf(session.id)).missed).toBe(false);
    expect(await endChatByRequester(undefined, c.id)).toBeNull();
    expect(await eventsOf(c.id, "chat_ended")).toHaveLength(1);
  });
});

describe("runChatIdleSweep — warning, end, close", () => {
  it("warns once at the idle limit less the lead, then ends `idle`; two sweeps change nothing more", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 26);
    expect(await runChatIdleSweep()).toMatchObject({ warned: 1, ended: 0 });
    expect(await runChatIdleSweep()).toMatchObject({ warned: 0, ended: 0 });
    const [warning] = await eventsOf(c.id, "chat_idle_warning");
    expect(warning).toMatchObject({ visibility: "PUBLIC", authorType: "SYSTEM" });
    expect((await sessionOf(session.id)).idleWarnedAt).not.toBeNull();
    expect(await eventsOf(c.id, "chat_idle_warning")).toHaveLength(1);

    // The warning is a public message, yet it does not restart the clock it measures.
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { lastRequesterMessageAt: ago(31) },
    });
    await prisma.helpdeskChatSession.update({
      where: { id: session.id },
      data: { acceptedAt: ago(31), queuedAt: ago(31) },
    });
    expect(await runChatIdleSweep()).toMatchObject({ ended: 1 });
    expect(await runChatIdleSweep()).toMatchObject({ warned: 0, ended: 0 });
    expect(await sessionOf(session.id)).toMatchObject({ state: "ENDED", endedBy: "idle" });
    expect(await eventsOf(c.id, "chat_ended")).toHaveLength(1);
  });

  it("a message after the warning arms the next one: a second quiet spell is warned again", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 26);
    await runChatIdleSweep();
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { lastRequesterMessageAt: ago(0) },
    });
    expect(await runChatIdleSweep()).toMatchObject({ warned: 0, ended: 0 });
    // The new spell is quiet long enough in its turn.
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { lastRequesterMessageAt: ago(26) },
    });
    await prisma.helpdeskChatSession.update({
      where: { id: session.id },
      data: { idleWarnedAt: ago(27) },
    });
    expect(await runChatIdleSweep()).toMatchObject({ warned: 1 });
  });

  it("reads the organisation's own timings; a queued chat is never idle", async () => {
    const { a, t, agent } = await world();
    await orgSetting(a.id, "helpdesk_chat_idle_minutes", 10, 30);
    const { session } = await quietChat(a, t.id, agent.id, 11);
    const queued = await quietChat(a, t.id, agent.id, 120);
    await prisma.helpdeskChatSession.update({
      where: { id: queued.session.id },
      data: { state: "QUEUED", agentId: null },
    });
    const other = await world();
    const elsewhere = await quietChat(other.a, other.t.id, other.agent.id, 11);
    expect(await runChatIdleSweep()).toMatchObject({ ended: 1 });
    expect((await sessionOf(session.id)).state).toBe("ENDED");
    expect((await sessionOf(queued.session.id)).state).toBe("QUEUED");
    expect((await sessionOf(elsewhere.session.id)).state).toBe("ACTIVE");
  });

  it("closes a ticketless conversation past its reopen window, not before, and never one with a ticket", async () => {
    const { a, t, agent } = await world();
    const past = await quietChat(a, t.id, agent.id, 1);
    const recent = await quietChat(a, t.id, agent.id, 1);
    const ticketed = await quietChat(a, t.id, agent.id, 1);
    await ticketOn(ticketed.c, "OPEN");
    for (const chat of [past, recent, ticketed]) await endChatByRequester(undefined, chat.c.id);
    await prisma.helpdeskChatSession.updateMany({
      where: { id: { in: [past.session.id, ticketed.session.id] } },
      data: { endedAt: ago(61) },
    });
    expect(await runChatIdleSweep()).toMatchObject({ closed: 1 });
    expect(await stored(past.c.id)).toMatchObject({ isOpen: false });
    expect((await stored(past.c.id)).closedAt).not.toBeNull();
    expect((await stored(recent.c.id)).isOpen).toBe(true);
    expect((await stored(ticketed.c.id)).isOpen).toBe(true);
    expect(await runChatIdleSweep()).toMatchObject({ closed: 0 });
  });

  it("runs as the helpdesk worker's `helpdesk.chat-idle` job", async () => {
    const { a, t, agent } = await world();
    const { session } = await quietChat(a, t.id, agent.id, 31);
    await processHelpdeskJob({ name: "helpdesk.chat-idle", data: {} } as Job);
    expect(await sessionOf(session.id)).toMatchObject({ state: "ENDED", endedBy: "idle" });
  });

  it("race — another sweep warns between this one's read and its lock: one warning", async () => {
    const { a, t, agent } = await world();
    const { c } = await quietChat(a, t.id, agent.id, 26);
    let inner: Awaited<ReturnType<typeof runChatIdleSweep>> | undefined;
    const outer = await runChatIdleSweep(undefined, {
      hooks: {
        afterRead: async () => {
          inner = await runChatIdleSweep();
        },
      },
    });
    expect(inner).toMatchObject({ warned: 1 });
    expect(outer).toMatchObject({ warned: 0 });
    expect(await eventsOf(c.id, "chat_idle_warning")).toHaveLength(1);
  });

  it("race — between the close pass's read and its lock: a ticket, a new chat, a later end each keep it open", async () => {
    const { a, t, agent } = await world();
    const chats = [
      await quietChat(a, t.id, agent.id, 1),
      await quietChat(a, t.id, agent.id, 1),
      await quietChat(a, t.id, agent.id, 1),
    ];
    for (const chat of chats) await endChatByRequester(undefined, chat.c.id);
    await prisma.helpdeskChatSession.updateMany({
      where: { id: { in: chats.map((chat) => chat.session.id) } },
      data: { endedAt: ago(61) },
    });
    const [ticketed, restarted, endedAgain] = chats as [
      (typeof chats)[0],
      (typeof chats)[0],
      (typeof chats)[0],
    ];
    const session = (c: { id: string }, data: object) =>
      prisma.helpdeskChatSession.create({
        data: {
          conversationId: c.id,
          organizationId: a.id,
          departmentId: t.id,
          firstSeq: 9,
          ...data,
        },
      });
    const result = await runChatIdleSweep(undefined, {
      hooks: {
        afterClosableRead: async () => {
          await ticketOn(ticketed.c, "OPEN");
          await session(restarted.c, { state: "QUEUED" });
          await session(endedAgain.c, {
            state: "ENDED",
            endedAt: new Date(),
            endedBy: "requester",
          });
        },
      },
    });
    expect(result).toMatchObject({ closed: 0 });
    for (const chat of chats) expect((await stored(chat.c.id)).isOpen).toBe(true);
  });

  it("race — the visitor's message commits while the sweep waits for the lock: the chat goes on", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 31);
    const { release, holder } = await holdLock(c.id, async (tx) => {
      await appendMessageInTransaction(tx as Parameters<typeof appendMessageInTransaction>[0], {
        conversationId: c.id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author: { type: "REQUESTER" },
        body: "still here",
        channel: "widget",
      });
    });
    // The sweep read the session as idle before the message committed.
    const sweep = runChatIdleSweep();
    await waitersAtLeast(1);
    release();
    await holder;
    expect(await sweep).toMatchObject({ ended: 0 });
    expect((await sessionOf(session.id)).state).toBe("ACTIVE");
    expect(await eventsOf(c.id, "chat_ended")).toHaveLength(0);
  });

  it("race — the sweep takes the lock first: it ends the chat, and the visitor's message lands after the end", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 31);
    const { release, holder } = await holdLock(c.id);
    const sweep = runChatIdleSweep();
    await waitersAtLeast(1);
    const message = appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER" },
      body: "are you there?",
      channel: "widget",
    });
    await waitersAtLeast(2);
    release();
    await holder;
    expect(await sweep).toMatchObject({ ended: 1 });
    const sent = (await message)!.message;
    const ended = await sessionOf(session.id);
    expect(ended).toMatchObject({ state: "ENDED", endedBy: "idle" });
    // Nothing lost: the message is on the open thread, after the session's range.
    expect(sent.seq).toBeGreaterThan(ended.lastSeq!);
    expect((await stored(c.id)).isOpen).toBe(true);
  });
});

describe("runChatIdleSweep — one organisation's backlog holds up no other", () => {
  // A page of two rows: organisation A fills it with rows not yet due by its own settings.
  const PAGE = { pageSize: 2 };

  it("closes B's due conversation while A holds more than a page of ended chats not yet due", async () => {
    const { a, t, agent } = await world();
    await orgSetting(a.id, "helpdesk_chat_reopen_minutes", 1440, 60);
    const held = [];
    for (let i = 0; i < 3; i += 1) held.push(await quietChat(a, t.id, agent.id, 1));
    const b = await world();
    const due = await quietChat(b.a, b.t.id, b.agent.id, 1);
    for (const chat of [...held, due]) await endChatByRequester(undefined, chat.c.id);
    // A's chats ended earlier than B's, so they come first; within A's day, none is due.
    await prisma.helpdeskChatSession.updateMany({
      where: { id: { in: held.map((chat) => chat.session.id) } },
      data: { endedAt: ago(120) },
    });
    await prisma.helpdeskChatSession.update({
      where: { id: due.session.id },
      data: { endedAt: ago(61) },
    });

    expect(await runChatIdleSweep(undefined, PAGE)).toMatchObject({ closed: 1 });
    expect((await stored(due.c.id)).isOpen).toBe(false);
    for (const chat of held) expect((await stored(chat.c.id)).isOpen).toBe(true);
  });

  it("ends B's idle chat while A holds more than a page of quiet chats, warned or not yet due", async () => {
    const { a, t, agent } = await world();
    await orgSetting(a.id, "helpdesk_chat_idle_minutes", 1440, 30);
    // Warned already for this quiet spell, its end a few minutes off.
    const warned = await quietChat(a, t.id, agent.id, 1437);
    await prisma.helpdeskChatSession.update({
      where: { id: warned.session.id },
      data: { idleWarnedAt: ago(1) },
    });
    const held = [warned];
    for (let i = 0; i < 2; i += 1) held.push(await quietChat(a, t.id, agent.id, 600));
    const b = await world();
    const due = await quietChat(b.a, b.t.id, b.agent.id, 31);

    expect(await runChatIdleSweep(undefined, PAGE)).toMatchObject({ warned: 0, ended: 1 });
    expect(await sessionOf(due.session.id)).toMatchObject({ state: "ENDED", endedBy: "idle" });
    for (const chat of held) expect((await sessionOf(chat.session.id)).state).toBe("ACTIVE");
  });

  it("a row whose transaction keeps failing does not stop the rows after it", async () => {
    const { a, t, agent } = await world();
    const broken = await quietChat(a, t.id, agent.id, 120);
    failing.add(broken.c.id);
    const b = await world();
    const due = await quietChat(b.a, b.t.id, b.agent.id, 31);

    // A page of one: the failing row, the quietest, has the front of it to itself.
    expect(await runChatIdleSweep(undefined, { pageSize: 1 })).toMatchObject({ ended: 1 });
    expect((await sessionOf(due.session.id)).state).toBe("ENDED");
    expect((await sessionOf(broken.session.id)).state).toBe("ACTIVE");
    // Nothing remembers it: the next run tries it again, and ends it once it no longer fails.
    failing.clear();
    expect(await runChatIdleSweep(undefined, { pageSize: 1 })).toMatchObject({ ended: 1 });
    expect((await sessionOf(broken.session.id)).state).toBe("ENDED");
  });

  it("stops after its limit of rows handled per pass, and the next run takes the rest", async () => {
    const { a, t, agent } = await world();
    for (let i = 0; i < 3; i += 1) await quietChat(a, t.id, agent.id, 31);
    expect(await runChatIdleSweep(undefined, { pageSize: 1, limit: 2 })).toMatchObject({
      ended: 2,
    });
    expect(await runChatIdleSweep(undefined, { pageSize: 1, limit: 2 })).toMatchObject({
      ended: 1,
    });
  });
});

describe("reopenChat — a new session on the same conversation", () => {
  async function endedChat(minutesAgo = 5) {
    const w = await world();
    const { c, session } = await quietChat(w.a, w.t.id, w.agent.id, 1);
    await endChatByRequester(undefined, c.id);
    await prisma.helpdeskChatSession.update({
      where: { id: session.id },
      data: { endedAt: ago(minutesAgo) },
    });
    return { ...w, c, session };
  }

  it("within the window, with its agent away: a QUEUED session, the conversation taken back and routed", async () => {
    const { t, agent, c, session } = await endedChat();
    const outcome = await reopenChat(undefined, c.id);
    expect(outcome).toMatchObject({ kind: "live", created: true });
    if (outcome.kind !== "live") throw new Error("unreachable");
    expect(outcome.session.id).not.toBe(session.id);
    expect(outcome.session).toMatchObject({ state: "QUEUED", agentId: null, departmentId: t.id });
    const [opened] = await eventsOf(c.id, "chat_reopened");
    expect(outcome.session.firstSeq).toBe(opened!.seq);
    expect((await stored(c.id)).assigneeId).toBeNull();
    const [moved] = (await eventsOf(c.id, "assignment")).slice(-1);
    expect(moved!.event).toMatchObject({ how: "unassign", from: { assigneeId: agent.id } });
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      expect.objectContaining({ conversationId: c.id }),
      expect.anything(),
    );
    expect((await sessionOf(session.id)).state).toBe("ENDED");
  });

  it("within the window, with its agent available: ACTIVE with them again", async () => {
    const { a, agent, c } = await endedChat();
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: agent.id, status: "ONLINE" },
    });
    await beat(a.id, agent.id);
    const outcome = await reopenChat(undefined, c.id);
    expect(outcome).toMatchObject({
      kind: "live",
      session: { state: "ACTIVE", agentId: agent.id },
    });
    expect((await stored(c.id)).assigneeId).toBe(agent.id);
  });

  it("within the window, its agent available but at the team's limit with none of their own: QUEUED, not served", async () => {
    const { a, t, agent, c } = await endedChat();
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: agent.id, status: "ONLINE" },
    });
    await beat(a.id, agent.id);
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t.id, maxConcurrentChats: 1 },
    });
    await quietChat(a, t.id, agent.id, 1); // serving 1: the team's limit
    const outcome = await reopenChat(undefined, c.id);
    expect(
      outcome,
      "the reopen counts the team's limit for an agent with none of their own",
    ).toMatchObject({ kind: "live", session: { state: "QUEUED", agentId: null } });
  });

  it("refuses: past the window, with a ticket, closed, never a chat", async () => {
    const expired = await endedChat(61);
    expect(await reopenChat(undefined, expired.c.id)).toEqual({
      kind: "refused",
      reason: "expired",
    });
    const ticketed = await endedChat();
    await ticketOn(ticketed.c, "OPEN");
    expect(await reopenChat(undefined, ticketed.c.id)).toEqual({
      kind: "refused",
      reason: "ticket",
    });
    const closed = await endedChat();
    await prisma.helpdeskConversation.update({
      where: { id: closed.c.id },
      data: { isOpen: false, closedAt: new Date() },
    });
    expect(await reopenChat(undefined, closed.c.id)).toEqual({ kind: "refused", reason: "closed" });
    const plain = await conversation(expired.a.id);
    expect(await reopenChat(undefined, plain.id)).toEqual({ kind: "refused", reason: "not_chat" });
    for (const c of [expired.c, ticketed.c, closed.c]) {
      expect(await prisma.helpdeskChatSession.count({ where: { conversationId: c.id } })).toBe(1);
    }
  });

  it("a live session already there is answered, not doubled", async () => {
    const { a, t, agent } = await world();
    const { c, session } = await quietChat(a, t.id, agent.id, 1);
    expect(await reopenChat(undefined, c.id)).toMatchObject({
      kind: "live",
      created: false,
      session: { id: session.id },
    });
  });

  it("race — two reopens at once: one new session, and both answer it", async () => {
    const { c } = await endedChat();
    const { release, holder } = await holdLock(c.id);
    const first = reopenChat(undefined, c.id);
    const second = reopenChat(undefined, c.id);
    await waitersAtLeast(2);
    release();
    await holder;
    const outcomes = await Promise.all([first, second]);
    const ids = outcomes.map((o) => (o.kind === "live" ? o.session.id : null));
    expect(ids[0]).not.toBeNull();
    expect(ids[0]).toBe(ids[1]);
    expect(outcomes.filter((o) => o.kind === "live" && o.created)).toHaveLength(1);
    expect(
      await prisma.helpdeskChatSession.count({
        where: { conversationId: c.id, state: { not: "ENDED" } },
      }),
    ).toBe(1);
  });
});
