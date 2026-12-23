import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  conversation,
  operator,
  organization,
  readStateOf,
  team,
  thread,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");

/**
 * The desk's badges (#182 C5a): each count is the open total of the list's
 * view of the same name, over what the caller may see. Cross-checked against
 * the list itself, so a count built from a different predicate fails here.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const COUNTS = `${DESK}/counts`;

describe("GET /admin/helpdesk/conversations/counts — the caller's open conversations by queue", () => {
  it("S1 200 · happy — each count equals the list's open total of its view", async () => {
    const [a, b] = [await organization(), await organization()];
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    await conversation(a.id, { assigneeId: agent.id });
    await conversation(a.id, { departmentId: mine.id });
    await conversation(a.id, { departmentId: mine.id, isOpen: false });
    const waiting = await conversation(a.id);
    await conversation(a.id, { departmentId: other.id });
    await conversation(b.id);
    await prisma.helpdeskChatSession.create({
      data: { organizationId: a.id, conversationId: waiting.id, firstSeq: 1 },
    });

    const res = await app.inject({ method: "GET", url: COUNTS, headers: agent.headers });
    expect(res.statusCode).toBe(200);
    const counts = res.json();
    expect(counts).toEqual({
      mine: 1,
      unassigned: 2,
      department: 1,
      all: 3,
      byDepartment: { [mine.id]: 1 },
      chatsWaiting: 1,
    });
    for (const view of ["mine", "unassigned", "department", "all"]) {
      const listed = await app.inject({
        method: "GET",
        url: `${DESK}?view=${view}&isOpen=true`,
        headers: agent.headers,
      });
      expect(listed.json().total, view).toBe(counts[view]);
    }
  });

  it("S2 200 · ownership — an overseer counts the organisation; another organisation's are never counted", async () => {
    const [a, b] = [await organization(), await organization()];
    const t = await team(a.id);
    const lead = await operator(app, a, ["helpdesk:oversee"]);
    await conversation(a.id, { departmentId: t.id });
    await conversation(a.id);
    await conversation(b.id);
    const counts = (await app.inject({ method: "GET", url: COUNTS, headers: lead.headers })).json();
    expect(counts).toMatchObject({ all: 2, unassigned: 2, mine: 0, department: 0 });
    expect(counts.byDepartment).toEqual({ [t.id]: 1 });
  });

  it("S3 200 · ownership — under `leads` the unrouted are not counted for an agent who leads nothing", async () => {
    const a = await organization();
    const t = await team(a.id);
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    await conversation(a.id);
    await conversation(a.id, { departmentId: t.id });
    const counts = (
      await app.inject({ method: "GET", url: COUNTS, headers: agent.headers })
    ).json();
    expect(counts).toMatchObject({ all: 1, unassigned: 1, department: 1 });
  });

  it("S4 200 · list — `@own` counts only what is assigned, and an empty desk counts zeros", async () => {
    const a = await organization();
    const own = await operator(app, a, ["helpdesk:work@own"], [await team(a.id)]);
    await conversation(a.id, { assigneeId: own.id });
    await conversation(a.id);
    const counts = (await app.inject({ method: "GET", url: COUNTS, headers: own.headers })).json();
    expect(counts).toMatchObject({ all: 1, mine: 1, unassigned: 0, department: 0 });

    const empty = await operator(app, await organization(), ["helpdesk:oversee"]);
    const none = (await app.inject({ method: "GET", url: COUNTS, headers: empty.headers })).json();
    expect(none).toEqual({
      mine: 0,
      unassigned: 0,
      department: 0,
      all: 0,
      byDepartment: {},
      chatsWaiting: 0,
    });
  });

  it("S5 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: COUNTS }), 401, "UNAUTHORIZED");
  });

  it("S6 403 · forbidden — neither work nor oversee", async () => {
    const op = await operator(app, await organization(), ["helpdesk:reports"]);
    expectError(
      await app.inject({ method: "GET", url: COUNTS, headers: op.headers }),
      403,
      "FORBIDDEN",
    );
  });

  it("S7 400 · validation — a query parameter it does not take", async () => {
    const op = await operator(app, await organization(), ["helpdesk:work"]);
    const res = await app.inject({
      method: "GET",
      url: `${COUNTS}?view=mine`,
      headers: op.headers,
    });
    expect(res.statusCode).toBe(400);
  });
});
