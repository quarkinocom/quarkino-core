import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
// The real `notify`, watched: what was sent, and the delivery rows it writes.
const sent = vi.hoisted(() => [] as unknown[][]);
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/services/notifications/notify.js")>();
  return {
    ...actual,
    notify: vi.fn((...args: Parameters<typeof actual.notify>) => {
      sent.push(args);
      return actual.notify(...args);
    }),
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { setFeature } = await import("../helpers/features.js");
const { closeSockets, openWs } = await import("../helpers/realtime.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { beat } = await import("../../src/services/helpdesk/routing/presence.service.js");
const { candidatesFor } = await import("../../src/services/helpdesk/routing/routing.service.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");
const { resetAudienceCachesForTests } =
  await import("../../src/services/helpdesk/realtime/audiences.js");
const { queueTopic } = await import("../../src/services/helpdesk/realtime/events.js");
const { resetRealtimeLossesForTests } = await import("../../src/services/realtime/api.js");
const {
  DESK,
  DESK_MODULES,
  clientId,
  conversation,
  operator,
  organization,
  rootOperator,
  stored,
  team,
  ticketOn,
} = await import("../helpers/helpdesk-desk.js");
const { CANNED } = await import("../helpers/helpdesk-canned.js");

/**
 * The helpdesk in the instance's own organisation, `org_root` (#182).
 *
 * Most installs run their desk there, and its id is the one organisation id
 * with a `_` in it: `helpdesk.agent:org_root_<userId>` was once split at every
 * `_` and refused every operator. Every account is also enrolled in `org_root`
 * by a database trigger, so a membership there proves nothing on its own: each
 * test below has somebody who is a member and must still be left out.
 *
 * One test per area, each through the operator's own requests and the
 * worker's own handler, never a helper that writes under the organisation id
 * the code is expected to use.
 */

let app: FastifyInstance;
const add = (queues.helpdeskQueue as { add: ReturnType<typeof vi.fn> }).add;
const ROOT = ROOT_ORGANIZATION_ID;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await closeSockets();
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await syncNotificationEvents(prisma);
  await setFeature("realtime", true);
  await setFeature("helpdesk_tickets", true);
  await prisma.notificationChannel.create({
    data: {
      name: "SMTP · default",
      type: "EMAIL_SMTP",
      isDefault: true,
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "no-reply@example.test",
      },
    },
  });
  resetAudienceCachesForTests();
  resetRealtimeLossesForTests();
  add.mockClear();
  sent.length = 0;
});
afterEach(async () => {
  await closeSockets();
});

/** The jobs of `name` the code put on the (mocked) helpdesk queue, as the worker receives them. */
const jobsNamed = (name: string) =>
  add.mock.calls
    .filter((call) => call[0] === name)
    .map((call) => ({ name: call[0], data: call[1] }) as unknown as Job);

/** What the watched `notify` was asked to send for `event`. */
const sends = (event: string) =>
  sent
    .filter((args) => args[0] === event)
    .map((args) => args[2] as { accounts?: string | string[]; emails?: unknown });

const asList = (accounts: string | string[] | undefined) =>
  accounts === undefined ? [] : Array.isArray(accounts) ? [...accounts].sort() : [accounts];

/** A team of the instance's own organisation, with these people on it. */
async function rootTeam(...members: { id: string; lead?: boolean }[]) {
  const t = await team(ROOT);
  for (const m of members) {
    await prisma.departmentMember.create({
      data: { departmentId: t.id, userId: m.id, isLead: m.lead ?? false },
    });
  }
  return t;
}

describe("the helpdesk in the instance's own organisation (`org_root`)", () => {
  it("routing — an operator made available by their own requests is handed a queued conversation by `helpdesk.route`", async () => {
    const agent = await rootOperator(app, ["helpdesk:work"]);
    // A member of `org_root` (every account is) on the team, without `helpdesk:work`: never a candidate.
    const bystander = await asUser(app);
    const t = await rootTeam(agent, bystander);
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: ROOT, departmentId: t.id, routingStrategy: "round_robin" },
    });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: ROOT, userId: bystander.id, status: "ONLINE" },
    });
    // ONLINE and present too: only `helpdesk:work` leaves them out.
    await beat(ROOT, bystander.id);
    const c = await conversation(ROOT, { departmentId: t.id });

    const heartbeat = await app.inject({
      method: "POST",
      url: "/admin/helpdesk/me/heartbeat",
      headers: agent.headers,
    });
    expect(heartbeat.statusCode).toBe(204);
    const online = await app.inject({
      method: "PUT",
      url: "/admin/helpdesk/me/status",
      headers: agent.headers,
      payload: { status: "ONLINE" },
    });
    expect(online.json().agent).toMatchObject({ organizationId: ROOT, available: true });

    expect(
      (await candidatesFor(ROOT, t.id)).map((x) => x.userId),
      "a member of org_root without helpdesk:work is a routing candidate",
    ).toEqual([agent.id]);
    const routes = jobsNamed("helpdesk.route");
    expect(
      routes.map((j) => j.data),
      "going ONLINE in org_root asked routing for nothing",
    ).toEqual([{ organizationId: ROOT, departmentId: t.id }]);
    await processHelpdeskJob(routes[0]!);

    expect(
      (await stored(c.id)).assigneeId,
      "routing handed an org_root conversation to nobody",
    ).toBe(agent.id);
    const profile = await prisma.helpdeskAgentProfile.findUniqueOrThrow({
      where: { organizationId_userId: { organizationId: ROOT, userId: agent.id } },
    });
    expect(profile.lastAssignedAt).not.toBeNull();
  });

  it("presence — status and heartbeat, then GET /me, for an operator acting in `org_root`", async () => {
    const agent = await rootOperator(app, ["helpdesk:work"]);
    const t = await rootTeam(agent);
    const me = () =>
      app.inject({ method: "GET", url: "/admin/helpdesk/me", headers: agent.headers });

    expect((await me()).json().agent).toMatchObject({
      organizationId: ROOT,
      status: "OFFLINE",
      present: false,
      available: false,
      departments: [{ id: t.id }],
    });

    const away = await app.inject({
      method: "PUT",
      url: "/admin/helpdesk/me/status",
      headers: agent.headers,
      payload: { status: "AWAY" },
    });
    expect(away.statusCode).toBe(200);
    const heartbeat = await app.inject({
      method: "POST",
      url: "/admin/helpdesk/me/heartbeat",
      headers: agent.headers,
    });
    expect(heartbeat.statusCode).toBe(204);
    expect((await me()).json().agent).toMatchObject({
      organizationId: ROOT,
      status: "AWAY",
      present: true,
      available: false,
    });

    const online = await app.inject({
      method: "PUT",
      url: "/admin/helpdesk/me/status",
      headers: agent.headers,
      payload: { status: "ONLINE" },
    });
    expect(online.statusCode).toBe(200);
    const read = (await me()).json().agent;
    expect(read, "an org_root operator, ONLINE and present, read as unavailable").toMatchObject({
      organizationId: ROOT,
      status: "ONLINE",
      present: true,
      available: true,
      departments: [{ id: t.id }],
    });
    expect(Date.parse(read.lastHeartbeatAt)).toBeLessThanOrEqual(Date.now());
    const rows = await prisma.helpdeskAgentProfile.findMany({ where: { userId: agent.id } });
    expect(rows.map((r) => [r.organizationId, r.status])).toEqual([[ROOT, "ONLINE"]]);
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { organizationId: ROOT, departmentId: t.id },
      expect.objectContaining({ jobId: `route-dept-${t.id}` }),
    );
  });

  it("🔒 queue topic — `org_org_root` and an `org_root` team's queue: admitted for who may see them, refused for anybody else, and told live", async () => {
    const member = await rootOperator(app, ["helpdesk:work"]);
    // Works in org_root, on no team: the unrouted queue, not the team's.
    const offTeam = await rootOperator(app, ["helpdesk:work"]);
    const overseer = await rootOperator(app, ["helpdesk:oversee"]);
    // Enrolled in org_root by the trigger like everybody, an operator only of B:
    // their grants through B's role, none of the instance's (the helper's
    // actor also holds them globally, which an invited operator never does).
    const b = await organization();
    const elsewhere = await operator(app, b, ["helpdesk:work", "helpdesk:oversee"]);
    await prisma.roleAssignment.deleteMany({ where: { userId: elsewhere.id } });
    await invalidateUser(elsewhere.id);
    const customer = await asUser(app);
    const t = await rootTeam(member);
    const unrouted = queueTopic(ROOT, null);
    const teamQueue = queueTopic(ROOT, t.id);
    expect(unrouted).toBe("helpdesk.queue:org_org_root");

    const connect = async (cookie: string) => {
      const ws = await openWs(app, { headers: { cookie } });
      expect(await ws.next()).toMatchObject({ type: "rt.subscribed", topics: [] });
      return ws;
    };
    const admittedTo = async (cookie: string, topics: string[]) => {
      const ws = await connect(cookie);
      ws.send({ op: "subscribe", topics });
      const admitted = ((await ws.nextOf("rt.subscribed")).topics as { topic: string }[]).map(
        (x) => x.topic,
      );
      await ws.close();
      return admitted;
    };

    expect(await admittedTo(member.cookie, [unrouted, teamQueue])).toEqual([unrouted, teamQueue]);
    expect(await admittedTo(offTeam.cookie, [unrouted, teamQueue])).toEqual([unrouted]);
    expect(await admittedTo(overseer.cookie, [unrouted, teamQueue])).toEqual([unrouted, teamQueue]);
    expect(
      await admittedTo(elsewhere.cookie, [unrouted, teamQueue]),
      "another organisation's operator read org_root's queues",
    ).toEqual([]);
    // Still an operator where they are one: the refusal is about org_root.
    const theirs = queueTopic(b.id, null);
    expect(await admittedTo(elsewhere.cookie, [theirs])).toEqual([theirs]);
    expect(
      await admittedTo(customer.cookie, [unrouted, teamQueue]),
      "a customer read org_root's queues",
    ).toEqual([]);

    const ws = await connect(member.cookie);
    ws.send({ op: "subscribe", topics: [unrouted, teamQueue] });
    await ws.nextOf("rt.subscribed");
    const write = (id: string) =>
      appendMessage({
        conversationId: id,
        kind: "TEXT",
        visibility: "PUBLIC",
        author: { type: "REQUESTER" },
        body: "Hello?",
        channel: "portal",
        clientMessageId: clientId(),
      });
    // `org_org_root` is one topic for the life of the instance: its log may
    // hold an earlier run's lines, so wait for this conversation's own.
    const lineFor = async (topic: string, id: string) => {
      for (;;) {
        const frame = await ws.nextOf("event");
        if (frame.topic === topic && (frame.data as { id?: string }).id === id) return frame;
      }
    };
    const loose = await conversation(ROOT);
    await write(loose.id);
    expect(await lineFor(unrouted, loose.id)).toMatchObject({ name: "conversation" });
    const routed = await conversation(ROOT, { departmentId: t.id });
    await write(routed.id);
    expect(await lineFor(teamQueue, routed.id)).toMatchObject({ name: "conversation" });
    await ws.close();
  });

  it("auto-status — `helpdesk.pending-auto-solve` and `helpdesk.auto-close` move an `org_root` ticket", async () => {
    const DAY = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const requester = await prisma.user.create({ data: { email: "sara@example.test" } });
    const quiet = await conversation(ROOT, {
      requesterUserId: requester.id,
      requesterEmail: "sara@example.test",
    });
    const solved = await conversation(ROOT);
    await ticketOn(quiet, "PENDING", 1);
    await ticketOn(solved, "SOLVED", 2);
    await prisma.helpdeskTicket.update({
      where: { conversationId: solved.id },
      data: { solvedAt: ago(5) },
    });
    await prisma.$executeRaw`UPDATE helpdesk_tickets SET updated_at = ${ago(8)} WHERE conversation_id = ${quiet.id}`;
    await prisma.$executeRaw`UPDATE helpdesk_tickets SET updated_at = ${ago(5)} WHERE conversation_id = ${solved.id}`;
    const statusOf = async (id: string) =>
      (await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: id } })).status;

    await processHelpdeskJob({ name: "helpdesk.pending-auto-solve", data: {} } as Job);
    expect(await statusOf(quiet.id), "a quiet org_root ticket was not auto-solved").toBe("SOLVED");
    const deliveries = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.ticket_auto_solved" },
    });
    expect(deliveries.map((d) => d.userId)).toEqual([requester.id]);

    await processHelpdeskJob({ name: "helpdesk.auto-close", data: {} } as Job);
    expect(await statusOf(solved.id), "a solved org_root ticket was not auto-closed").toBe(
      "CLOSED",
    );
    expect((await stored(solved.id)).isOpen).toBe(false);
    // Solved just now by the first job: inside its window, not closed.
    expect(await statusOf(quiet.id)).toBe("SOLVED");
  });

  it("canned replies — written in `org_root` (one's own, and a team's shared one) and used in a reply there", async () => {
    const agent = await rootOperator(app, ["helpdesk:work"]);
    const configurer = await rootOperator(app, ["helpdesk:configure"]);
    const t = await rootTeam(agent);
    const own = await app.inject({
      method: "POST",
      url: CANNED,
      headers: agent.headers,
      payload: { shortcut: "hi", title: "Hello", body: { en: "Hi {{requester.name}}" } },
    });
    expect(own.statusCode).toBe(201);
    const shared = await app.inject({
      method: "POST",
      url: CANNED,
      headers: configurer.headers,
      payload: {
        shortcut: "eta",
        title: "On its way",
        body: { en: "#{{conversation.number}} is on its way" },
        shared: true,
        departmentId: t.id,
      },
    });
    expect(shared.statusCode, shared.body).toBe(201);
    const rows = await prisma.helpdeskCannedReply.findMany({ orderBy: { shortcut: "asc" } });
    expect(rows.map((r) => [r.shortcut, r.organizationId, r.ownerUserId])).toEqual([
      ["eta", ROOT, null],
      ["hi", ROOT, agent.id],
    ]);
    const listed = await app.inject({ method: "GET", url: CANNED, headers: agent.headers });
    expect(
      (listed.json().cannedReplies as { shortcut: string }[]).map((r) => r.shortcut).sort(),
    ).toEqual(["eta", "hi"]);

    const c = await conversation(ROOT, { departmentId: t.id, requesterName: "Sara" });
    await ticketOn(c, "OPEN", 42);
    const post = (cannedReplyId: string, body: string) =>
      app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/messages`,
        headers: agent.headers,
        payload: { body, visibility: "PUBLIC", clientMessageId: clientId(), cannedReplyId },
      });
    const first = await post(own.json().cannedReply.id, "Hi {{requester.name}}");
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().message.body).toBe("Hi Sara");
    const second = await post(
      shared.json().cannedReply.id,
      "#{{conversation.number}} is on its way",
    );
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json().message.body).toBe("#42 is on its way");
  });

  it("notifications — an assignment and the team's fan-out reach `org_root` operators; the requester's email is sent", async () => {
    const agent = await rootOperator(app, ["helpdesk:work"]);
    const colleague = await rootOperator(app, ["helpdesk:work"]);
    const lead = await rootOperator(app, ["helpdesk:work", "helpdesk:assign"]);
    // On the team and a member of org_root (everybody is), without `helpdesk:work`: told nothing.
    const bystander = await asUser(app);
    const t = await rootTeam(agent, colleague, lead, bystander);
    const requester = await prisma.user.create({ data: { email: `req-${clientId()}@x.test` } });

    // The team's fan-out: a requester's message on a ticket nobody owns.
    const unowned = await conversation(ROOT, {
      departmentId: t.id,
      requesterUserId: requester.id,
      requesterEmail: null,
    });
    await ticketOn(unowned, "OPEN", 7);
    await appendMessage({
      conversationId: unowned.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER", userId: requester.id },
      body: "Any news?",
      channel: "portal",
      clientMessageId: clientId(),
    });
    const teamJobs = jobsNamed("helpdesk.notify-team");
    expect(teamJobs).toHaveLength(1);
    await processHelpdeskJob(teamJobs[0]!);
    const [toTeam] = sends("helpdesk.requester_replied");
    expect(
      asList(toTeam?.accounts as string[] | undefined),
      "the org_root team was not told of the requester's message",
    ).toEqual([agent.id, colleague.id, lead.id].sort());

    // An assignment by the lead: the new assignee is told, in their inbox and by push.
    const c = await conversation(ROOT, {
      departmentId: t.id,
      requesterUserId: requester.id,
      requesterEmail: null,
    });
    await ticketOn(c, "OPEN", 8);
    const assigned = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/assign`,
      headers: lead.headers,
      payload: { assigneeId: agent.id },
    });
    expect(assigned.statusCode, assigned.body).toBe(200);
    expect(
      sends("helpdesk.assigned").map((s) => asList(s.accounts as string[])),
      "an org_root operator was not told of an assignment",
    ).toEqual([[agent.id]]);
    const inbox = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.assigned" },
    });
    expect(inbox.map((d) => [d.userId, d.channelKind]).sort()).toEqual([
      [agent.id, "inbox"],
      [agent.id, "push"],
    ]);

    // The agent's public answer: the delayed requester email, from its job.
    add.mockClear();
    const answer = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/messages`,
      headers: agent.headers,
      payload: { body: "It arrives Monday.", visibility: "PUBLIC", clientMessageId: clientId() },
    });
    expect(answer.statusCode, answer.body).toBe(201);
    const emailJobs = jobsNamed("helpdesk.notify-requester");
    expect(emailJobs.map((j) => j.data)).toEqual([{ conversationId: c.id }]);
    await processHelpdeskJob(emailJobs[0]!);
    const emails = await prisma.notificationDelivery.findMany({
      where: { eventKey: "helpdesk.reply_waiting", channelKind: "email" },
    });
    expect(
      emails.map((d) => [d.userId, d.originId]),
      "the requester of an org_root conversation was not emailed",
    ).toEqual([[requester.id, c.id]]);
  });
});
