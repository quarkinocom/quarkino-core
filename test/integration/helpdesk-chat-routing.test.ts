import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { assign, claim, release } =
  await import("../../src/services/helpdesk/routing/assignment.service.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { runRouteJob } = await import("../../src/services/helpdesk/routing/routing.service.js");
const { beat, presenceStore } =
  await import("../../src/services/helpdesk/routing/presence.service.js");
const { setFeature } = await import("../helpers/features.js");
const { chatSlotFreed } =
  await import("../../src/services/helpdesk/chat/routing/chat-routing.service.js");
const { decideAvailability, teamChatAvailability } =
  await import("../../src/services/helpdesk/chat/routing/availability.service.js");
const { expectedWait, queueStanding } =
  await import("../../src/services/helpdesk/chat/routing/queue.service.js");
const {
  CHAT_OFFLINE_GRACE_MS,
  chatStartPlan,
  convertWaitingChat,
  openOfflineTicket,
  runChatOfflineSweep,
} = await import("../../src/services/helpdesk/chat/offline.service.js");
const {
  DESK_MODULES,
  conversation,
  operator,
  organization,
  queuedChat,
  sessionOf,
  stored,
  team,
  ticketOn,
  widgetVisitor,
} = await import("../helpers/helpdesk-desk.js");

/**
 * Live-chat routing and offline (#183 D5, `livechat-technical.md` §4.2, §4.4,
 * §6, §13.5–6): a chat's session follows its owner, an operator serves at most
 * their chat limit, the routing pass hands chats out by chat load, a team's
 * availability, a visitor's place in the queue, and a chat nobody can take
 * becoming a ticket. The three races (two pickups of one chat, two chats for
 * one operator at their limit, a conversion and an agent coming back) are each
 * held open at a rendezvous: the second party is seen waiting on a database
 * lock before the first commits.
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
});

type Org = { id: string; key: string };

/** Declared ONLINE and with a live heartbeat. */
async function available(org: Org, userId: string, maxConcurrentChats?: number) {
  await prisma.helpdeskAgentProfile.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId } },
    create: { organizationId: org.id, userId, status: "ONLINE", maxConcurrentChats },
    update: { status: "ONLINE", maxConcurrentChats },
  });
  await beat(org.id, userId);
}

function settings(
  org: Org,
  departmentId: string,
  data: {
    routingStrategy?: string;
    maxConcurrentChats?: number;
    maxQueueLength?: number;
    officeHours?: object;
  } = {},
) {
  return prisma.helpdeskDepartmentSettings.create({
    data: { organizationId: org.id, departmentId, routingStrategy: "manual", ...data },
  });
}

async function world(strategy = "least_loaded", limit?: number) {
  const a = await organization();
  const t = await team(a.id);
  await settings(a, t.id, {
    routingStrategy: strategy,
    ...(limit ? { maxConcurrentChats: limit } : {}),
  });
  const x = await operator(app, a, ["helpdesk:work"], [t]);
  const y = await operator(app, a, ["helpdesk:work"], [t]);
  return { a, t, x, y };
}

/** Some backend of this database waits on a lock: the second party has reached the rendezvous. */
async function untilSomebodyWaitsOnALock(): Promise<boolean> {
  for (let i = 0; i < 400; i += 1) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
}

/** A refusal's message key, or "done" when the promise kept. */
const outcomeOf = (p: Promise<unknown>) =>
  p.then(
    () => "done",
    (error: { messageKey?: string }) => error.messageKey ?? String(error),
  );

describe("a chat's session follows its owner", () => {
  it("a claim makes it ACTIVE with the claimer, once accepted; a release queues it again", async () => {
    const { a, t, x } = await world("manual");
    const c = await queuedChat(a.id, { departmentId: t.id });
    await claim(undefined, c.id, { by: { userId: x.id } });
    const served = await sessionOf(c.id);
    expect(served).toMatchObject({ state: "ACTIVE", agentId: x.id });
    expect(served.acceptedAt).not.toBeNull();

    await release(undefined, c.id, { by: { userId: x.id } });
    const back = await sessionOf(c.id);
    expect(back).toMatchObject({ state: "QUEUED", agentId: null, departmentId: t.id });
    // The first time an agent took it stays.
    expect(back.acceptedAt).toEqual(served.acceptedAt);
  });

  it("a claim at the operator's limit is 409 over_capacity, and nothing moves", async () => {
    const { a, t, x } = await world("manual", 1);
    const first = await queuedChat(a.id, { departmentId: t.id });
    const second = await queuedChat(a.id, { departmentId: t.id });
    await claim(undefined, first.id, { by: { userId: x.id } });
    const refused = await outcomeOf(claim(undefined, second.id, { by: { userId: x.id } }));
    expect(refused).toBe("helpdesk.over_capacity");
    expect((await stored(second.id)).assigneeId).toBeNull();
    expect(await sessionOf(second.id)).toMatchObject({ state: "QUEUED", agentId: null });
  });

  it("the operator's own limit wins over the team's; a ticket is never counted", async () => {
    const { a, t, x } = await world("manual", 1);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: x.id, maxConcurrentChats: 2 },
    });
    // Owned tickets are not chats.
    await conversation(a.id, { departmentId: t.id, assigneeId: x.id });
    const chats = [
      await queuedChat(a.id, { departmentId: t.id }),
      await queuedChat(a.id, { departmentId: t.id }),
      await queuedChat(a.id, { departmentId: t.id }),
    ];
    const outcomes = [];
    for (const c of chats)
      outcomes.push(await outcomeOf(claim(undefined, c.id, { by: { userId: x.id } })));
    expect(outcomes).toEqual(["done", "done", "helpdesk.over_capacity"]);
  });

  it("a lead's assignment hands over an ACTIVE chat even to somebody at their limit", async () => {
    const { a, t, x, y } = await world("manual", 1);
    const mine = await queuedChat(a.id, { departmentId: t.id });
    const theirs = await queuedChat(a.id, { departmentId: t.id });
    await claim(undefined, mine.id, { by: { userId: x.id } });
    await claim(undefined, theirs.id, { by: { userId: y.id } });
    const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t]);
    await assign(undefined, mine.id, { assigneeId: y.id, by: { userId: lead.id } });
    expect(await sessionOf(mine.id)).toMatchObject({ state: "ACTIVE", agentId: y.id });
  });

  it("a ticket (no session) is claimed as before", async () => {
    const { a, t, x } = await world("manual", 1);
    await claim(undefined, (await queuedChat(a.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    const ticket = await conversation(a.id, { departmentId: t.id });
    expect(await outcomeOf(claim(undefined, ticket.id, { by: { userId: x.id } }))).toBe("done");
  });
});

describe("races, held at a rendezvous", () => {
  it("two agents pick up one chat at once: one serves it, the other is 409 already_claimed", async () => {
    const { a, t, x, y } = await world("manual");
    const c = await queuedChat(a.id, { departmentId: t.id });
    let second: Promise<string> | undefined;
    await prisma.$transaction(async (tx) => {
      await claim(tx, c.id, { by: { userId: x.id } });
      second = outcomeOf(claim(undefined, c.id, { by: { userId: y.id } }));
      expect(await untilSomebodyWaitsOnALock()).toBe(true);
    });
    expect(await second).toBe("helpdesk.already_claimed");
    expect((await stored(c.id)).assigneeId).toBe(x.id);
    expect(await sessionOf(c.id)).toMatchObject({ state: "ACTIVE", agentId: x.id });
  });

  it("two chats for one operator one short of their limit at once: the second is 409 over_capacity", async () => {
    const { a, t, x } = await world("manual", 2);
    const served = await queuedChat(a.id, { departmentId: t.id });
    await claim(undefined, served.id, { by: { userId: x.id } });
    const c1 = await queuedChat(a.id, { departmentId: t.id });
    const c2 = await queuedChat(a.id, { departmentId: t.id });
    let second: Promise<string> | undefined;
    let waited = false;
    await prisma.$transaction(async (tx) => {
      await claim(tx, c1.id, { by: { userId: x.id } });
      second = outcomeOf(claim(undefined, c2.id, { by: { userId: x.id } }));
      // Waits on the operator's chat lock, not on c2's row (nobody else holds it).
      waited = await untilSomebodyWaitsOnALock();
    });
    expect(await second).toBe("helpdesk.over_capacity");
    expect(waited).toBe(true);
    const active = await prisma.helpdeskChatSession.count({
      where: { organizationId: a.id, agentId: x.id, state: "ACTIVE" },
    });
    expect(active).toBe(2);
  });

  it("a conversion that finds an agent took the chat meanwhile does nothing: no ticket, still served", async () => {
    const { a, t, x } = await world("least_loaded");
    const c = await queuedChat(a.id, { departmentId: t.id });
    const outcome = await convertWaitingChat(c.id, "nobody_available", {
      hooks: {
        // Decided offline; before its lock, the agent comes back and routing hands the chat out.
        beforeLock: async () => {
          await available(a, x.id);
          await runRouteJob({ organizationId: a.id, departmentId: t.id });
        },
      },
    });
    expect(outcome).toEqual({ kind: "skipped", reason: "not_waiting" });
    expect(await sessionOf(c.id)).toMatchObject({ state: "ACTIVE", agentId: x.id });
    expect(await prisma.helpdeskTicket.count({ where: { conversationId: c.id } })).toBe(0);
  });

  it("a routing pass that picked an agent while the chat was converted serves no session beside the ticket", async () => {
    const { a, t, x } = await world("least_loaded");
    const c = await queuedChat(a.id, { departmentId: t.id });
    await available(a, x.id);
    await runRouteJob(
      { organizationId: a.id, departmentId: t.id },
      {
        hooks: {
          afterPick: async () => {
            expect((await convertWaitingChat(c.id, "nobody_available")).kind).toBe("converted");
          },
        },
      },
    );
    expect(await sessionOf(c.id)).toMatchObject({ state: "ENDED", endedBy: "converted" });
    expect(await prisma.helpdeskTicket.count({ where: { conversationId: c.id } })).toBe(1);
    expect(
      await prisma.helpdeskChatSession.count({ where: { conversationId: c.id, state: "ACTIVE" } }),
    ).toBe(0);
  });
});

describe("the routing pass hands chats out by chat capacity", () => {
  it("least_loaded counts chats, not open tickets", async () => {
    const { a, t, x, y } = await world("least_loaded");
    await available(a, x.id);
    await available(a, y.id);
    // x owns three tickets; y serves one chat.
    for (let i = 0; i < 3; i += 1)
      await conversation(a.id, { departmentId: t.id, assigneeId: x.id });
    const busy = await queuedChat(a.id, { departmentId: t.id });
    await claim(undefined, busy.id, { by: { userId: y.id } });
    const c = await queuedChat(a.id, { departmentId: t.id });
    await runRouteJob({ conversationId: c.id });
    expect(await sessionOf(c.id)).toMatchObject({ state: "ACTIVE", agentId: x.id });
    expect((await stored(c.id)).assigneeId).toBe(x.id);
  });

  it("nobody is handed more than their limit; the rest wait in the queue", async () => {
    const { a, t, x, y } = await world("round_robin", 1);
    await available(a, x.id);
    await available(a, y.id);
    const chats = [
      await queuedChat(a.id, { departmentId: t.id }),
      await queuedChat(a.id, { departmentId: t.id }),
      await queuedChat(a.id, { departmentId: t.id }),
    ];
    const [outcome] = await runRouteJob({ organizationId: a.id, departmentId: t.id });
    expect(outcome).toEqual({ kind: "routed", assigned: 2, waiting: 1 });
    const states = await Promise.all(chats.map((c) => sessionOf(c.id)));
    expect(states.map((s) => s.state)).toEqual(["ACTIVE", "ACTIVE", "QUEUED"]);
    expect(new Set(states.slice(0, 2).map((s) => s.agentId))).toEqual(new Set([x.id, y.id]));
  });

  it("somebody at their limit is not offered the chat: the next in turn with room takes it in the same pass", async () => {
    const { a, t, x, y } = await world("round_robin", 1);
    await available(a, x.id);
    await available(a, y.id);
    // x is first in turn (never handed one by routing) but serves their one chat already.
    await claim(undefined, (await queuedChat(a.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    await prisma.helpdeskAgentProfile.update({
      where: { organizationId_userId: { organizationId: a.id, userId: y.id } },
      data: { lastAssignedAt: new Date() },
    });
    const c = await queuedChat(a.id, { departmentId: t.id });
    const [outcome] = await runRouteJob({ organizationId: a.id, departmentId: t.id });
    expect(outcome).toEqual({ kind: "routed", assigned: 1, waiting: 0 });
    expect(await sessionOf(c.id)).toMatchObject({ state: "ACTIVE", agentId: y.id });
  });

  it("a ticket in the same queue is still handed out when every chat waits", async () => {
    const { a, t, x } = await world("least_loaded", 1);
    await available(a, x.id);
    await claim(undefined, (await queuedChat(a.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    const waiting = await queuedChat(a.id, { departmentId: t.id });
    const ticket = await conversation(a.id, { departmentId: t.id });
    await runRouteJob({ organizationId: a.id, departmentId: t.id });
    expect((await stored(ticket.id)).assigneeId).toBe(x.id);
    expect(await sessionOf(waiting.id)).toMatchObject({ state: "QUEUED", agentId: null });
    expect((await stored(waiting.id)).assigneeId).toBeNull();
  });

  it("a freed slot asks routing to pass over the operator's teams", async () => {
    const { a, t, x } = await world();
    await chatSlotFreed(a.id, x.id);
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { organizationId: a.id, departmentId: t.id },
      expect.objectContaining({ jobId: `route-dept-${t.id}` }),
    );
  });
});

describe("a team's availability (§6)", () => {
  it("decides: inactive, outside hours, nobody, busy, a full queue, online", () => {
    const base = { teamActive: true, open: true, queued: 0, maxQueueLength: null };
    const full = { load: 3, capacity: 3 };
    const room = { load: 1, capacity: 3 };
    expect(decideAvailability({ ...base, teamActive: false, rooms: [room] }).reason).toBe(
      "team_inactive",
    );
    expect(decideAvailability({ ...base, open: false, rooms: [room] }).reason).toBe(
      "outside_hours",
    );
    expect(decideAvailability({ ...base, rooms: [] }).reason).toBe("nobody_available");
    expect(decideAvailability({ ...base, rooms: [full] })).toEqual({ state: "busy" });
    expect(
      decideAvailability({ ...base, rooms: [full], queued: 4, maxQueueLength: 4 }).reason,
    ).toBe("queue_full");
    expect(decideAvailability({ ...base, rooms: [full], queued: 3, maxQueueLength: 4 }).state).toBe(
      "busy",
    );
    expect(decideAvailability({ ...base, rooms: [full, room] })).toEqual({ state: "online" });
  });

  it("reads the team: nobody present, then online, then busy at the limit, then a full queue", async () => {
    const { a, t, x } = await world("manual", 1);
    expect(await teamChatAvailability(a.id, t.id)).toEqual({
      state: "offline",
      reason: "nobody_available",
    });
    await available(a, x.id);
    expect((await teamChatAvailability(a.id, t.id)).state).toBe("online");
    await claim(undefined, (await queuedChat(a.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    expect((await teamChatAvailability(a.id, t.id)).state).toBe("busy");
    await prisma.helpdeskDepartmentSettings.update({
      where: { organizationId_departmentId: { organizationId: a.id, departmentId: t.id } },
      data: { maxQueueLength: 1 },
    });
    await queuedChat(a.id, { departmentId: t.id });
    expect(await teamChatAvailability(a.id, t.id)).toEqual({
      state: "offline",
      reason: "queue_full",
    });
  });

  it("outside its office hours in Asia/Tehran the team is offline, and says when it opens", async () => {
    const a = await organization();
    const t = await team(a.id);
    // Saturday to Wednesday, 09:00–18:00 Tehran time (UTC+03:30).
    const day = [[540, 1080]];
    await settings(a, t.id, {
      officeHours: {
        timeZone: "Asia/Tehran",
        weekly: { sat: day, sun: day, mon: day, tue: day, wed: day },
      },
    });
    const x = await operator(app, a, ["helpdesk:work"], [t]);
    await available(a, x.id);
    // Thursday 2027-01-07 12:00 Tehran = 08:30 UTC: closed (a weekend day there).
    const thursday = new Date("2027-01-07T08:30:00Z");
    expect(await teamChatAvailability(a.id, t.id, thursday)).toEqual({
      state: "offline",
      reason: "outside_hours",
      // Saturday 09:00 Tehran = 05:30 UTC.
      opensAt: "2027-01-09T05:30:00.000Z",
    });
    // Saturday 2027-01-09 10:00 Tehran = 06:30 UTC: open.
    expect((await teamChatAvailability(a.id, t.id, new Date("2027-01-09T06:30:00Z"))).state).toBe(
      "online",
    );
  });

  it("another organisation's team, and an inactive one, take no chat", async () => {
    const { a, t } = await world();
    const b = await organization();
    expect((await teamChatAvailability(b.id, t.id)).reason).toBe("team_inactive");
    await prisma.department.update({ where: { id: t.id }, data: { isActive: false } });
    expect((await teamChatAvailability(a.id, t.id)).reason).toBe("team_inactive");
  });

  it("a chat with no team asks every operator of the organisation who may work it", async () => {
    const a = await organization();
    expect((await teamChatAvailability(a.id, null)).reason).toBe("nobody_available");
    const x = await operator(app, a, ["helpdesk:work"]);
    await available(a, x.id);
    expect((await teamChatAvailability(a.id, null)).state).toBe("online");
    // Present in another organisation is not present here.
    const b = await organization();
    expect((await teamChatAvailability(b.id, null)).reason).toBe("nobody_available");
  });
});

describe("a visitor's place in the queue (§4.2)", () => {
  it("the median wait of recent chats times the position, hidden under five samples", () => {
    expect(expectedWait([10, 20, 30, 40], 1)).toBeNull();
    expect(expectedWait([10, 20, 30, 40, 1000], 1)).toBe(30);
    expect(expectedWait([10, 20, 30, 40, 50, 60], 3)).toBe(105);
  });

  it("ranks by queuedAt in the same queue; another organisation's conversation is not there", async () => {
    const { a, t, x } = await world("manual");
    const now = Date.now();
    const at = (s: number) => new Date(now - s * 1000);
    const c1 = await queuedChat(a.id, { departmentId: t.id, queuedAt: at(300) });
    const c2 = await queuedChat(a.id, { departmentId: t.id, queuedAt: at(200) });
    // Another team's queue is another line.
    await queuedChat(a.id, { departmentId: (await team(a.id)).id, queuedAt: at(400) });
    expect(await queueStanding(a.id, c2.id)).toEqual({ position: 2, expectedWaitSeconds: null });
    expect((await queueStanding(a.id, c1.id))?.position).toBe(1);
    expect(await queueStanding((await organization()).id, c1.id)).toBeNull();
    await claim(undefined, c1.id, { by: { userId: x.id } });
    expect(await queueStanding(a.id, c1.id)).toBeNull();
    expect((await queueStanding(a.id, c2.id))?.position).toBe(1);
  });

  it("with five recent chats taken, the expected wait is their median times the position", async () => {
    const { a, t } = await world("manual");
    const now = new Date();
    for (const wait of [30, 60, 90, 120, 150]) {
      const c = await queuedChat(a.id, { departmentId: t.id });
      const queuedAt = new Date(now.getTime() - 10 * 60_000);
      await prisma.helpdeskChatSession.update({
        where: { id: c.session.id },
        data: {
          state: "ENDED",
          endedAt: now,
          endedBy: "agent",
          queuedAt,
          acceptedAt: new Date(queuedAt.getTime() + wait * 1000),
        },
      });
    }
    // An old one is out of the window.
    const old = await queuedChat(a.id, { departmentId: t.id });
    await prisma.helpdeskChatSession.update({
      where: { id: old.session.id },
      data: {
        state: "ENDED",
        endedAt: now,
        endedBy: "agent",
        queuedAt: new Date(now.getTime() - 3 * 3600_000),
        acceptedAt: new Date(now.getTime() - 2 * 3600_000),
      },
    });
    await queuedChat(a.id, { departmentId: t.id });
    const mine = await queuedChat(a.id, { departmentId: t.id });
    expect(await queueStanding(a.id, mine.id, now)).toEqual({
      position: 2,
      expectedWaitSeconds: 180,
    });
  });
});

describe("offline (§4.4)", () => {
  // An offline ticket is one the visitor must be able to read: the tickets on, unless a test says.
  beforeEach(async () => {
    await setFeature("helpdesk_tickets", true);
  });

  it("with the instance's tickets off, an offline message waits as a chat, and the sweep converts nothing", async () => {
    await setFeature("helpdesk_tickets", false);
    const { a, t } = await world();
    expect(await chatStartPlan(a.id, t.id, "ticket")).toMatchObject({
      live: false,
      outcome: "queued_chat",
    });
    const c = await queuedChat(a.id, { departmentId: t.id });
    const later = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);
    expect(await runChatOfflineSweep(later)).toEqual({
      looked: 1,
      converted: 0,
      skipped: "tickets_off",
    });
    expect((await sessionOf(c.id)).state).toBe("QUEUED");
  });

  it("with presence unreadable (Redis away), the sweep stands down rather than read everybody as gone", async () => {
    const { a, t } = await world();
    const c = await queuedChat(a.id, { departmentId: t.id });
    const ping = vi.spyOn(presenceStore()!, "ping").mockRejectedValueOnce(new Error("down"));
    const later = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);
    try {
      expect(await runChatOfflineSweep(later)).toEqual({
        looked: 1,
        converted: 0,
        skipped: "presence_unreadable",
      });
    } finally {
      ping.mockRestore();
    }
    expect((await sessionOf(c.id)).state).toBe("QUEUED");
    expect(await prisma.helpdeskTicket.count({ where: { conversationId: c.id } })).toBe(0);
  });

  it("the start plan: live while somebody is there, else the widget's offline outcome", async () => {
    const { a, t, x } = await world();
    expect(await chatStartPlan(a.id, t.id, "ticket")).toMatchObject({
      live: false,
      outcome: "ticket",
      availability: { reason: "nobody_available" },
    });
    expect((await chatStartPlan(a.id, t.id, "queued_chat")) as { outcome?: string }).toMatchObject({
      outcome: "queued_chat",
    });
    await available(a, x.id);
    expect((await chatStartPlan(a.id, t.id, "ticket")).live).toBe(true);
  });

  it("the offline message's ticket is NEW, from chat, its subject the visitor's first words", async () => {
    const a = await organization();
    const c = await conversation(a.id, { channel: "chat" });
    await appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER" },
      body: "  My parcel\nnever came  ",
      channel: "chat",
    });
    const ticket = await prisma.$transaction((tx) =>
      openOfflineTicket(tx, { conversationId: c.id, organizationId: a.id }),
    );
    expect(ticket).toMatchObject({
      status: "NEW",
      subject: "My parcel never came",
      sourceType: "chat",
      number: 1,
    });
  });

  it("the sweep turns a chat waiting past its grace with nobody left into a ticket, once", async () => {
    const { a, t } = await world();
    const { visitor } = await widgetVisitor(a.id, "ticket");
    const c = await queuedChat(a.id, { departmentId: t.id, visitorId: visitor.id });
    const now = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);
    expect(await runChatOfflineSweep(now)).toEqual({ looked: 1, converted: 1 });
    expect(await sessionOf(c.id)).toMatchObject({
      state: "ENDED",
      endedBy: "converted",
      missed: true,
    });
    const ticket = await prisma.helpdeskTicket.findUniqueOrThrow({
      where: { conversationId: c.id },
    });
    expect(ticket).toMatchObject({
      status: "NEW",
      sourceType: "chat",
      subject: "Where is my order?",
    });
    const conv = await stored(c.id);
    expect(conv.isOpen).toBe(true);
    const events = await prisma.helpdeskMessage.findMany({
      where: { conversationId: c.id, kind: "EVENT" },
    });
    expect(events.map((m) => m.event)).toContainEqual({
      type: "chat_offline",
      reason: "nobody_available",
    });
    // Routed again as a ticket.
    expect(add).toHaveBeenCalledWith("helpdesk.route", { conversationId: c.id }, expect.anything());
    expect(await runChatOfflineSweep(now)).toEqual({ looked: 0, converted: 0 });
  });

  it("the sweep leaves a chat within its grace, a queued_chat widget's, and a busy team's", async () => {
    const { a, t, x } = await world("manual", 1);
    const later = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);
    const { visitor: queued } = await widgetVisitor(a.id, "queued_chat");
    const kept = await queuedChat(a.id, { departmentId: t.id, visitorId: queued.id });
    expect((await runChatOfflineSweep(new Date())).looked).toBe(0);
    // A queued_chat widget's chat is not the sweep's at all: its read leaves it out.
    expect(await runChatOfflineSweep(later)).toEqual({ looked: 0, converted: 0 });
    expect((await sessionOf(kept.id)).state).toBe("QUEUED");

    // Somebody is there, only at their limit: the queue waits.
    await available(a, x.id);
    await claim(undefined, (await queuedChat(a.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    const waiting = await queuedChat(a.id, { departmentId: t.id });
    expect((await runChatOfflineSweep(later)).converted).toBe(0);
    expect((await sessionOf(waiting.id)).state).toBe("QUEUED");
  });

  it("one organisation's chats the sweep passes over hold up no other's: B's chat becomes its ticket", async () => {
    // A is the organisation whose id Postgres sorts first, so its chats came first.
    const [first, second] = [await organization(), await organization()];
    const sorted = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM organizations WHERE id IN (${first.id}, ${second.id}) ORDER BY id LIMIT 1`;
    const [a, b] = sorted[0]!.id === first.id ? [first, second] : [second, first];

    const ta = await team(a.id);
    await settings(a, ta.id, { routingStrategy: "manual", maxConcurrentChats: 1 });
    const { visitor: waits } = await widgetVisitor(a.id, "queued_chat");
    const passedOver = [];
    for (let i = 0; i < 2; i += 1) {
      passedOver.push(await queuedChat(a.id, { departmentId: ta.id, visitorId: waits.id }));
    }
    // A team with somebody at their limit: its queue waits its turn.
    const full = await team(a.id);
    await settings(a, full.id, { routingStrategy: "manual", maxConcurrentChats: 1 });
    const x = await operator(app, a, ["helpdesk:work"], [full]);
    await available(a, x.id);
    await claim(undefined, (await queuedChat(a.id, { departmentId: full.id })).id, {
      by: { userId: x.id },
    });
    for (let i = 0; i < 2; i += 1) {
      passedOver.push(await queuedChat(a.id, { departmentId: full.id }));
    }

    const tb = await team(b.id);
    const due = await queuedChat(b.id, { departmentId: tb.id });
    const later = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);

    // Fewer conversions in a run than A has chats waiting.
    const result = await runChatOfflineSweep(later, { limit: 3 });
    expect(result.converted).toBe(1);
    expect(await sessionOf(due.id)).toMatchObject({ state: "ENDED", endedBy: "converted" });
    expect(await prisma.helpdeskTicket.count({ where: { conversationId: due.id } })).toBe(1);
    for (const chat of passedOver) expect((await sessionOf(chat.id)).state).toBe("QUEUED");
  });

  it("a conversion that throws does not stop the chats after it", async () => {
    const a = await organization();
    const t = await team(a.id);
    const broken = await queuedChat(a.id, {
      departmentId: t.id,
      queuedAt: new Date(Date.now() - 60_000),
    });
    const due = await queuedChat(a.id, { departmentId: t.id });
    // A ticket already on the conversation: opening its offline ticket throws.
    await ticketOn(broken, "NEW", 99);
    const later = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);
    expect((await runChatOfflineSweep(later)).converted).toBe(1);
    expect((await sessionOf(due.id)).state).toBe("ENDED");
    expect((await sessionOf(broken.id)).state).toBe("QUEUED");
  });

  it("the sweep does not convert a waiting chat only because the office hours closed", async () => {
    const a = await organization();
    const t = await team(a.id);
    await settings(a, t.id, { officeHours: { timeZone: "Asia/Tehran", weekly: {} } });
    const x = await operator(app, a, ["helpdesk:work"], [t]);
    await available(a, x.id);
    const c = await queuedChat(a.id, { departmentId: t.id });
    const later = new Date(Date.now() + CHAT_OFFLINE_GRACE_MS + 1000);
    expect((await runChatOfflineSweep(later)).converted).toBe(0);
    expect((await sessionOf(c.id)).state).toBe("QUEUED");
  });
});
