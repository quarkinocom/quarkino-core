import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: () => Promise.resolve(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError } = await import("../../helpers/contract.js");
const { resetWidgetCachesForTests } =
  await import("../../../src/services/helpdesk/chat/widget-page.service.js");
const { beat } = await import("../../../src/services/helpdesk/routing/presence.service.js");
const { claim } = await import("../../../src/services/helpdesk/routing/assignment.service.js");
const { chatStartPlan } = await import("../../../src/services/helpdesk/chat/offline.service.js");
const { base, organization, visitorOf, widget, widgetCall } =
  await import("../../helpers/helpdesk-widget.js");
const { operator, queuedChat, team } = await import("../../helpers/helpdesk-desk.js");

/**
 * The widget's availability and its start are D5's (#183 reconcile of D3 with
 * D5, `livechat-technical.md` §4.4, §6): the page shows what
 * `teamChatAvailability` says of each team (office hours, who is available,
 * their capacity, the queue limit), and a start follows `chatStartPlan`.
 *
 * Every case has an operator ONLINE, with a live heartbeat, on the team: with
 * nobody there the page read offline before the reconcile too, and a test
 * of hours or of the queue would pass for the wrong reason.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["helpdesk"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("helpdesk_chat", true);
  await setFeature("helpdesk_tickets", true);
  resetWidgetCachesForTests();
});

type Settings = { maxConcurrentChats?: number; maxQueueLength?: number; officeHours?: object };

/** An organisation, its team with `settings`, an operator available on it, and a widget offering it. */
async function world(settings: Settings = {}, offlineMode = "ticket") {
  const org = await organization();
  const t = await team(org.id);
  await prisma.helpdeskDepartmentSettings.create({
    data: { organizationId: org.id, departmentId: t.id, routingStrategy: "manual", ...settings },
  });
  const x = await operator(app, org, ["helpdesk:work"], [t]);
  await prisma.helpdeskAgentProfile.create({
    data: { organizationId: org.id, userId: x.id, status: "ONLINE" },
  });
  await beat(org.id, x.id);
  const w = await widget(org.id, { departmentIds: [t.id], offlineMode });
  const v = await visitorOf(app, w);
  return { org, t, x, w, v };
}

/** Office hours that are closed now: one hour, at midnight UTC, three days from today. */
function closedNow() {
  const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const open = days[(new Date().getUTCDay() + 3) % 7]!;
  return { timeZone: "UTC", weekly: { [open]: [[0, 60]] } };
}

const start = (w: { key: string }, token: string, email?: string) =>
  widgetCall(
    app,
    "POST",
    `${base(w)}/conversations`,
    { token },
    {
      body: "Are you there?",
      clientMessageId: randomUUID(),
      ...(email ? { preChat: { email } } : {}),
    },
  );

describe("the widget's availability and start, as D5 decides", () => {
  it("within its hours, with somebody available who has room: online, and a start is a queued chat", async () => {
    const { w, v, t } = await world();
    const page = await widgetCall(app, "GET", base(w), {});
    expect(page.json().availability).toEqual({
      state: "online",
      departments: [{ id: t.id, state: "online" }],
    });
    const res = await start(w, v.token);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().conversation).toMatchObject({ kind: "chat", chat: { state: "queued" } });
  });

  it("a widget whose only team is outside its office hours shows offline, and a start is the offline ticket", async () => {
    const { org, w, v, t } = await world({ officeHours: closedNow() });
    const page = await widgetCall(app, "GET", base(w), {});
    expect(
      page.json().availability,
      "the page must count the team's office hours, though an operator is online",
    ).toMatchObject({
      state: "offline",
      reason: "outside_hours",
      opensAt: expect.any(String),
      departments: [{ id: t.id, state: "offline", reason: "outside_hours" }],
    });
    const plan = await chatStartPlan(org.id, t.id, "ticket");
    expect(plan).toMatchObject({ live: false, outcome: "ticket" });
    expect(page.json().availability.opensAt).toBe(plan.availability.opensAt);

    const none = await start(w, v.token);
    const refusal = expectError(none, 422, "VALIDATION_FAILED");
    expect(refusal.details?.fieldKeys).toEqual({
      "preChat.email": "helpdesk.offline_email_required",
    });
    const res = await start(w, v.token, "after.hours@example.test");
    expect(res.statusCode, res.body).toBe(201);
    expect(
      res.json().conversation,
      "a start outside the hours must be D5's offline ticket",
    ).toMatchObject({
      kind: "ticket",
      chat: null,
    });
    const ticket = await prisma.helpdeskTicket.findFirstOrThrow({
      where: { conversationId: res.json().conversation.id },
    });
    // D5's `openOfflineTicket`: NEW, its subject the visitor's first words.
    expect(ticket).toMatchObject({ status: "NEW", subject: "Are you there?" });
    expect(await prisma.helpdeskChatSession.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("outside its hours with the `queued_chat` mode, a start queues the chat for whoever comes", async () => {
    const { w, v } = await world({ officeHours: closedNow() }, "queued_chat");
    const res = await start(w, v.token);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().conversation).toMatchObject({ kind: "chat", chat: { state: "queued" } });
  });

  it("everybody at their limit with room in the queue: busy reads online, and a start is a queued chat", async () => {
    const { org, w, v, t, x } = await world({ maxConcurrentChats: 1, maxQueueLength: 2 });
    await claim(undefined, (await queuedChat(org.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    expect((await chatStartPlan(org.id, t.id, "ticket")).availability.state).toBe("busy");
    const page = await widgetCall(app, "GET", base(w), {});
    expect(page.json().availability).toEqual({
      state: "online",
      departments: [{ id: t.id, state: "online" }],
    });
    const res = await start(w, v.token);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().conversation).toMatchObject({ kind: "chat", chat: { state: "queued" } });
  });

  it("a team at its queue limit shows offline (`unavailable`), and a start is the offline ticket", async () => {
    const { org, w, v, t, x } = await world({ maxConcurrentChats: 1, maxQueueLength: 1 });
    await claim(undefined, (await queuedChat(org.id, { departmentId: t.id })).id, {
      by: { userId: x.id },
    });
    await queuedChat(org.id, { departmentId: t.id });
    expect(await chatStartPlan(org.id, t.id, "ticket")).toMatchObject({
      live: false,
      outcome: "ticket",
      availability: { state: "offline", reason: "queue_full" },
    });
    const page = await widgetCall(app, "GET", base(w), {});
    expect(
      page.json().availability,
      "the page must count the team's queue limit, though an operator is online",
    ).toEqual({
      state: "offline",
      reason: "unavailable",
      departments: [{ id: t.id, state: "offline", reason: "unavailable" }],
    });
    expect(
      expectError(await start(w, v.token), 422, "VALIDATION_FAILED").details?.fieldKeys,
    ).toEqual({
      "preChat.email": "helpdesk.offline_email_required",
    });
    const res = await start(w, v.token, "queue@example.test");
    expect(res.statusCode, res.body).toBe(201);
    expect(
      res.json().conversation,
      "a start past the queue limit must be D5's offline ticket",
    ).toMatchObject({
      kind: "ticket",
    });
  });

  it("a start reads D5's plan afresh, never the page's cached availability", async () => {
    const { org, w, v, t } = await world();
    // The page reads online, and keeps it for a few seconds.
    expect((await widgetCall(app, "GET", base(w), {})).json().availability.state).toBe("online");
    await prisma.helpdeskDepartmentSettings.update({
      where: { organizationId_departmentId: { organizationId: org.id, departmentId: t.id } },
      data: { officeHours: closedNow() },
    });
    expect((await widgetCall(app, "GET", base(w), {})).json().availability.state).toBe("online");
    const res = await start(w, v.token, "fresh@example.test");
    expect(res.statusCode, res.body).toBe(201);
    expect(
      res.json().conversation,
      "the start must follow D5's plan as it stands, not the page's cached online",
    ).toMatchObject({ kind: "ticket" });
  });

  it("with several teams, the overall state is where a chat with no team goes, so the page and the start agree", async () => {
    const { org, t, x } = await world({ officeHours: closedNow() });
    const u = await team(org.id);
    await prisma.helpdeskDepartmentSettings.create({
      data: {
        organizationId: org.id,
        departmentId: u.id,
        routingStrategy: "manual",
        officeHours: closedNow(),
      },
    });
    await prisma.departmentMember.create({ data: { departmentId: u.id, userId: x.id } });
    const w = await widget(org.id, { departmentIds: [t.id, u.id], offlineMode: "ticket" });
    const v = await visitorOf(app, w);
    const page = (await widgetCall(app, "GET", base(w), {})).json().availability;
    // Both teams are closed; a chat with no team goes to the unrouted queue, which has no
    // hours of its own and an operator there: overall online.
    expect(page).toMatchObject({
      state: "online",
      departments: [
        { id: t.id, state: "offline", reason: "outside_hours" },
        { id: u.id, state: "offline", reason: "outside_hours" },
      ],
    });
    expect((await chatStartPlan(org.id, null, "ticket")).live).toBe(true);
    const unpicked = await start(w, v.token);
    expect(unpicked.statusCode, unpicked.body).toBe(201);
    expect(unpicked.json().conversation).toMatchObject({ kind: "chat", chat: { state: "queued" } });
    // A team picked reads that team's state: closed, so the offline ticket.
    const other = await visitorOf(app, w);
    const picked = await widgetCall(
      app,
      "POST",
      `${base(w)}/conversations`,
      { token: other.token },
      {
        body: "For the closed team",
        clientMessageId: randomUUID(),
        preChat: { departmentId: t.id, email: "picked@example.test" },
      },
    );
    expect(picked.statusCode, picked.body).toBe(201);
    expect(picked.json().conversation).toMatchObject({ kind: "ticket" });
  });

  it("🔒 the availability names no operator: no id, no count, only states and reasons", async () => {
    const { w, x } = await world();
    const page = await widgetCall(app, "GET", base(w), {});
    expect(page.body).not.toContain(x.id);
    expect(Object.keys(page.json().availability).sort()).toEqual(["departments", "state"]);
  });
});
