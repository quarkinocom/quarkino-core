import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { claim, release } =
  await import("../../src/services/helpdesk/routing/assignment.service.js");
const { routeDepartment, runRouteJob } =
  await import("../../src/services/helpdesk/routing/routing.service.js");
const { beat, presenceStore, routeNotKey } =
  await import("../../src/services/helpdesk/routing/presence.service.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { DESK_MODULES, auditOf, conversation, eventsOf, operator, organization, stored, team } =
  await import("../helpers/helpdesk-desk.js");

/**
 * The routing engine (#182 C8, `shared-foundations.md` §9): who is a
 * candidate, what each strategy picks, and the two guards that keep one
 * conversation from getting two owners — one pass per department at a time
 * (the lock), and the hand-out written only if nobody owns it yet (the
 * assignment service's `onlyIfUnassigned`). Each guard has its own test, so
 * breaking either one fails a test of its own.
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

/** Declared ONLINE and with a live heartbeat: what routing needs of a team member. */
async function available(org: Org, userId: string) {
  await prisma.helpdeskAgentProfile.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId } },
    create: { organizationId: org.id, userId, status: "ONLINE" },
    update: { status: "ONLINE" },
  });
  await beat(org.id, userId);
}

function routes(org: Org, departmentId: string, routingStrategy: string) {
  return prisma.helpdeskDepartmentSettings.create({
    data: { organizationId: org.id, departmentId, routingStrategy },
  });
}

async function world(strategy = "round_robin") {
  const a = await organization();
  const t = await team(a.id);
  await routes(a, t.id, strategy);
  const [x, y] = [
    await operator(app, a, ["helpdesk:work"], [t]),
    await operator(app, a, ["helpdesk:work"], [t]),
  ];
  return { a, t, x, y };
}

const ownerOf = async (id: string) => (await stored(id)).assigneeId;

describe("helpdesk.route — the strategies", () => {
  it("round_robin: never handed one first, then the longest ago, written as the system's move", async () => {
    const { a, t, x, y } = await world();
    await available(a, x.id);
    await available(a, y.id);
    const [first, second] = [x.id, y.id].sort();
    const cs = [
      await conversation(a.id, { departmentId: t.id }),
      await conversation(a.id, { departmentId: t.id }),
      await conversation(a.id, { departmentId: t.id }),
    ];
    const [outcome] = await runRouteJob({ organizationId: a.id, departmentId: t.id });
    expect(outcome).toEqual({ kind: "routed", assigned: 3, waiting: 0 });
    expect([await ownerOf(cs[0]!.id), await ownerOf(cs[1]!.id), await ownerOf(cs[2]!.id)]).toEqual([
      first,
      second,
      first,
    ]);
    const profiles = await prisma.helpdeskAgentProfile.findMany({
      where: { organizationId: a.id },
    });
    expect(profiles.every((p) => p.lastAssignedAt !== null)).toBe(true);
    const [event] = await eventsOf(cs[0]!.id, "assignment");
    expect(event).toMatchObject({ authorType: "SYSTEM", visibility: "INTERNAL" });
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(3);
  });

  it("least_loaded: the one owning fewer open conversations, until they are level", async () => {
    const { a, t, x, y } = await world("least_loaded");
    await available(a, x.id);
    await available(a, y.id);
    await conversation(a.id, { departmentId: t.id, assigneeId: x.id });
    await conversation(a.id, { departmentId: t.id, assigneeId: x.id });
    // Closed ones are not load.
    await conversation(a.id, { departmentId: t.id, assigneeId: y.id, isOpen: false });
    const c1 = await conversation(a.id, { departmentId: t.id });
    const c2 = await conversation(a.id, { departmentId: t.id });
    await runRouteJob({ organizationId: a.id, departmentId: t.id });
    expect(await ownerOf(c1.id)).toBe(y.id);
    expect(await ownerOf(c2.id)).toBe(y.id);
  });

  it("manual, no settings, an inactive team, a strategy nobody composes: nothing is handed out", async () => {
    const a = await organization();
    const [manual, none, inactive, unknown] = [
      await team(a.id),
      await team(a.id),
      await team(a.id),
      await team(a.id),
    ];
    await routes(a, manual.id, "manual");
    await routes(a, inactive.id, "round_robin");
    await routes(a, unknown.id, "by_the_moon");
    await prisma.department.update({ where: { id: inactive.id }, data: { isActive: false } });
    const x = await operator(app, a, ["helpdesk:work"], [manual, none, inactive, unknown]);
    await available(a, x.id);
    const reasons: string[] = [];
    for (const t of [manual, none, inactive, unknown]) {
      const c = await conversation(a.id, { departmentId: t.id });
      const [outcome] = await runRouteJob({ conversationId: c.id });
      reasons.push(outcome!.kind === "skipped" ? outcome!.reason : outcome!.kind);
      expect(await ownerOf(c.id)).toBeNull();
    }
    expect(reasons).toEqual(["manual", "manual", "department_inactive", "strategy_not_composed"]);
  });

  it("an unrouted conversation, a closed one, a spam one and an owned one are not routed", async () => {
    const { a, t, x, y } = await world();
    await available(a, x.id);
    const unrouted = await conversation(a.id);
    const closed = await conversation(a.id, { departmentId: t.id, isOpen: false });
    const owned = await conversation(a.id, { departmentId: t.id, assigneeId: y.id });
    const spam = await conversation(a.id, { departmentId: t.id });
    await prisma.helpdeskConversation.update({ where: { id: spam.id }, data: { isSpam: true } });
    expect(await runRouteJob({ conversationId: unrouted.id })).toEqual([
      { kind: "skipped", reason: "not_routable" },
    ]);
    for (const c of [closed, owned, spam]) await runRouteJob({ conversationId: c.id });
    expect(await ownerOf(closed.id)).toBeNull();
    expect(await ownerOf(owned.id)).toBe(y.id);
    expect(await ownerOf(spam.id)).toBeNull();
  });
});

describe("helpdesk.route — who is a candidate", () => {
  it("only a team member ONLINE, present and holding helpdesk:work, with an ACTIVE membership", async () => {
    const a = await organization();
    const [t, elsewhere] = [await team(a.id), await team(a.id)];
    await routes(a, t.id, "round_robin");
    const away = await operator(app, a, ["helpdesk:work"], [t]);
    const absent = await operator(app, a, ["helpdesk:work"], [t]);
    const overseer = await operator(app, a, ["helpdesk:oversee"], [t]);
    const otherTeam = await operator(app, a, ["helpdesk:work"], [elsewhere]);
    const suspended = await operator(app, a, ["helpdesk:work"], [t]);
    for (const u of [away, overseer, otherTeam, suspended]) await available(a, u.id);
    await prisma.helpdeskAgentProfile.update({
      where: { organizationId_userId: { organizationId: a.id, userId: away.id } },
      data: { status: "AWAY" },
    });
    // Declared ONLINE with no heartbeat.
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: absent.id, status: "ONLINE" },
    });
    await prisma.membership.update({
      where: { userId_organizationId: { userId: suspended.id, organizationId: a.id } },
      data: { status: "SUSPENDED" },
    });
    await invalidateUser(suspended.id);
    const c = await conversation(a.id, { departmentId: t.id });
    const [outcome] = await runRouteJob({ conversationId: c.id });
    expect(outcome).toEqual({ kind: "routed", assigned: 0, waiting: 1 });
    expect(await ownerOf(c.id)).toBeNull();

    // Then one becomes available: the next pass hands it to them.
    const ready = await operator(app, a, ["helpdesk:work"], [t]);
    await available(a, ready.id);
    await runRouteJob({ conversationId: c.id });
    expect(await ownerOf(c.id)).toBe(ready.id);
  });

  it("a presence in another organisation does not count here", async () => {
    const { a, t, x } = await world();
    const b = await organization();
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: x.id, status: "ONLINE" },
    });
    await beat(b.id, x.id);
    const c = await conversation(a.id, { departmentId: t.id });
    await runRouteJob({ conversationId: c.id });
    expect(await ownerOf(c.id)).toBeNull();
  });

  it("a conversation given back is not handed straight back to whoever gave it", async () => {
    const { a, t, x, y } = await world();
    await available(a, x.id);
    const c = await conversation(a.id, { departmentId: t.id });
    await claim(undefined, c.id, { by: { userId: x.id } });
    add.mockClear();
    await release(undefined, c.id, { by: { userId: x.id } });
    // The release asked for a pass that leaves x out.
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { conversationId: c.id, notTo: x.id },
      expect.objectContaining({ jobId: `route-${c.id}`, removeOnComplete: true }),
    );
    const target = add.mock.calls[0]![1] as { conversationId: string; notTo: string };
    await runRouteJob(target);
    expect(await ownerOf(c.id)).toBeNull();
    await available(a, y.id);
    await runRouteJob(target);
    expect(await ownerOf(c.id)).toBe(y.id);
  });
});

describe("helpdesk.route — a release stays released from its releaser", () => {
  it("the 30 s sweep does not hand a released conversation back, even to the only one available", async () => {
    const { a, t, x } = await world();
    await available(a, x.id);
    const c = await conversation(a.id, { departmentId: t.id });
    const other = await conversation(a.id, { departmentId: t.id });
    await claim(undefined, c.id, { by: { userId: x.id } });
    await release(undefined, c.id, { by: { userId: x.id } });
    // Remembered in Redis for ten minutes, by conversation.
    expect(await presenceStore()!.get(routeNotKey(c.id))).toBe(x.id);
    const ttl = await presenceStore()!.ttl(routeNotKey(c.id));
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
    // The sweep, not the release's own job: no notTo travels with it.
    await runRouteJob({});
    expect(await ownerOf(c.id)).toBeNull();
    // Only that conversation is held from x: the other one in the queue is theirs.
    expect(await ownerOf(other.id)).toBe(x.id);
  });
});

describe("helpdesk.route — what asks for a pass", () => {
  it("a ticket an operator opens on a team asks for one; one opened with no team does not", async () => {
    const { t, x } = await world();
    const open = (over: object) =>
      app.inject({
        method: "POST",
        url: "/admin/helpdesk/tickets",
        headers: x.headers,
        payload: {
          requester: { email: "caller@x.test" },
          subject: "Cannot log in",
          body: "The code never arrives.",
          clientMessageId: randomUUID(),
          ...over,
        },
      });
    const onTeam = await open({ departmentId: t.id });
    expect(onTeam.statusCode, onTeam.body).toBe(201);
    const id = onTeam.json().conversationId as string;
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { conversationId: id },
      expect.objectContaining({ jobId: `route-${id}` }),
    );
    add.mockClear();
    const unrouted = await open({});
    expect(unrouted.statusCode, unrouted.body).toBe(201);
    expect(add.mock.calls.filter((c) => c[0] === "helpdesk.route")).toHaveLength(0);
  });
});

describe("helpdesk.route — one conversation, one owner", () => {
  it("the lock: a second pass over the same team while the first is choosing does nothing (busy)", async () => {
    const { a, t, x, y } = await world();
    await available(a, x.id);
    await available(a, y.id);
    const c = await conversation(a.id, { departmentId: t.id });

    // Rendezvous: the first pass stops after choosing, before it writes, until
    // the second pass has run to its end.
    let resume!: () => void;
    const paused = new Promise<void>((r) => (resume = r));
    let reached!: () => void;
    const atPick = new Promise<void>((r) => (reached = r));
    const first = routeDepartment(
      { organizationId: a.id, departmentId: t.id, only: c.id },
      {
        hooks: {
          afterPick: async () => {
            reached();
            await paused;
          },
        },
      },
    );
    await atPick;
    const second = await routeDepartment({ organizationId: a.id, departmentId: t.id, only: c.id });
    resume();
    expect(second).toEqual({ kind: "busy" });
    expect(await first).toEqual({ kind: "routed", assigned: 1, waiting: 0 });
    expect(await eventsOf(c.id, "assignment")).toHaveLength(1);
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(1);
  });

  it("the conditional write: a claim between the pick and the write wins, and the pass assigns nothing", async () => {
    const { a, t, x, y } = await world();
    await available(a, x.id);
    const c = await conversation(a.id, { departmentId: t.id });
    const outcome = await routeDepartment(
      { organizationId: a.id, departmentId: t.id, only: c.id },
      {
        hooks: {
          // The pass has picked x; y claims it before the pass writes.
          afterPick: async () => {
            await claim(undefined, c.id, { by: { userId: y.id } });
          },
        },
      },
    );
    expect(outcome).toEqual({ kind: "routed", assigned: 0, waiting: 1 });
    expect(await ownerOf(c.id)).toBe(y.id);
    const moves = await eventsOf(c.id, "assignment");
    expect(moves.map((m) => (m.event as { how: string }).how)).toEqual(["claim"]);
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(0);
  });
});

describe("helpdesk.route — the sweep", () => {
  it("passes over every team that routes automatically and has somebody waiting, and no other", async () => {
    const a = await organization();
    const [auto, manual] = [await team(a.id), await team(a.id)];
    await routes(a, auto.id, "least_loaded");
    await routes(a, manual.id, "manual");
    const x = await operator(app, a, ["helpdesk:work"], [auto, manual]);
    await available(a, x.id);
    const queued = await conversation(a.id, { departmentId: auto.id });
    const waits = await conversation(a.id, { departmentId: manual.id });
    const outcomes = await runRouteJob({});
    expect(outcomes).toEqual([{ kind: "routed", assigned: 1, waiting: 0 }]);
    expect(await ownerOf(queued.id)).toBe(x.id);
    expect(await ownerOf(waits.id)).toBeNull();
  });
});
