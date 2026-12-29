import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  auditOf,
  conversation,
  operator,
  organization,
  stored,
  team,
  ticketOn,
} = await import("../../../helpers/helpdesk-desk.js");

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

/**
 * Bulk (#182 C5b): one action over up to 100 conversations, each id tried on
 * its own and answered on its own. A refusal of one never undoes another.
 */

const bulk = (headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: `${DESK}/bulk`, headers, payload });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t]);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const mine = [
    await conversation(a.id, { departmentId: t.id }),
    await conversation(a.id, { departmentId: t.id }),
  ];
  return { a, t, lead, agent, mine };
}

describe("POST /admin/helpdesk/conversations/bulk — one action over many", () => {
  it("S1 200 · round-trip — assign: every id done, each recorded", async () => {
    const { lead, agent, mine } = await world();
    const res = await bulk(lead.headers, {
      action: "assign",
      ids: mine.map((c) => c.id),
      params: { assigneeId: agent.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ action: "assign", processed: 2, succeeded: 2, failed: 0 });
    for (const c of mine) expect((await stored(c.id)).assigneeId).toBe(agent.id);
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(2);
  });

  it("S9 200 · ownership — assign to a team the caller is not on, and release out of sight: each move is `ok`", async () => {
    const { a, lead, mine } = await world();
    const other = await team(a.id);
    const ids = mine.map((c) => c.id);
    const sent = await bulk(lead.headers, {
      action: "assign",
      ids,
      params: { departmentId: other.id, note: "billing" },
    });
    expect(sent.json()).toMatchObject({ succeeded: 2, failed: 0 });
    for (const id of ids) expect((await stored(id)).departmentId).toBe(other.id);
    // Moved, they are out of the caller's sight: a second go fails as a missing one does.
    const again = await bulk(lead.headers, {
      action: "assign",
      ids,
      params: { departmentId: other.id, note: "billing" },
    });
    expect(again.json()).toMatchObject({ succeeded: 0, failed: 2 });
    expect(again.json().results[0].errorKey).toBe("helpdesk.conversation_not_found");

    const theirs = await conversation(a.id, { departmentId: other.id, assigneeId: lead.id });
    const back = await bulk(lead.headers, { action: "release", ids: [theirs.id], params: {} });
    expect(back.json()).toMatchObject({ succeeded: 1, failed: 0 });
    expect((await stored(theirs.id)).assigneeId).toBeNull();
  });

  it("S2 200 · partial failure — one result per id, in order: another organisation's and a missing one fail as a 404 would, the rest are done", async () => {
    const { lead, mine } = await world();
    const elsewhere = await conversation((await organization()).id);
    const ids = [mine[0]!.id, elsewhere.id, "cm_missing", mine[1]!.id];
    const res = await bulk(lead.headers, { action: "tag", ids, params: { add: ["Urgent"] } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ processed: 4, succeeded: 2, failed: 2 });
    expect(body.results.map((r: { id: string; ok: boolean }) => [r.id, r.ok])).toEqual([
      [ids[0], true],
      [ids[1], false],
      [ids[2], false],
      [ids[3], true],
    ]);
    expect(body.results[1].errorKey).toBe("helpdesk.conversation_not_found");
    expect(body.results[1]).toEqual(body.results[2] && { ...body.results[2], id: ids[1] });
    expect((await stored(mine[1]!.id)).tags).toContain("urgent");
    expect((await stored(elsewhere.id)).tags).toEqual([]);
  });

  it("S3 200 · partial failure — status over tickets: the machine refuses a CLOSED one, moves the rest", async () => {
    const { lead, mine } = await world();
    await ticketOn(mine[0]!, "OPEN", 1);
    await ticketOn(mine[1]!, "CLOSED", 2);
    const res = await bulk(lead.headers, {
      action: "status",
      ids: mine.map((c) => c.id),
      params: { status: "PENDING" },
    });
    expect(res.json().results[1]).toMatchObject({
      ok: false,
      errorKey: "helpdesk.invalid_transition",
    });
    expect(
      (await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: mine[0]!.id } }))
        .status,
    ).toBe("PENDING");
  });

  it("S4 200 · round-trip — a repeated id is done once", async () => {
    const { lead, mine } = await world();
    const res = await bulk(lead.headers, {
      action: "release",
      ids: [mine[0]!.id, mine[0]!.id],
      params: {},
    });
    expect(res.json()).toMatchObject({ processed: 1 });
  });

  it("S5 403 · forbidden — assign without helpdesk:assign; spam without moderate; oversee alone", async () => {
    const { a, agent, mine } = await world();
    const ids = mine.map((c) => c.id);
    expectError(
      await bulk(agent.headers, { action: "assign", ids, params: { assigneeId: agent.id } }),
      403,
      "FORBIDDEN",
    );
    expectError(await bulk(agent.headers, { action: "spam", ids, params: {} }), 403, "FORBIDDEN");
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(
      await bulk(overseer.headers, { action: "tag", ids, params: { add: ["x"] } }),
      403,
      "FORBIDDEN",
    );
    for (const c of mine) expect((await stored(c.id)).assigneeId).toBeNull();
  });

  it("S6 422 · validation — the parameters an action needs are missing", async () => {
    const { lead, mine } = await world();
    const res = await bulk(lead.headers, { action: "status", ids: [mine[0]!.id], params: {} });
    expect(expectFieldValidationError(res).key).toBe("helpdesk.bulk_params_invalid");
  });

  it("S7 400 · validation — no ids, more than 100, an unknown action", async () => {
    const { lead } = await world();
    expectValidationError(await bulk(lead.headers, { action: "tag", ids: [], params: {} }), "ids");
    const many = Array.from({ length: 101 }, (_, i) => `c${i}`);
    expectValidationError(
      await bulk(lead.headers, { action: "tag", ids: many, params: {} }),
      "ids",
    );
    expectValidationError(
      await bulk(lead.headers, { action: "nuke", ids: ["x"], params: {} }),
      "action",
    );
  });

  it("S8 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/bulk`, payload: {} }),
      401,
      "UNAUTHORIZED",
    );
  });
});
