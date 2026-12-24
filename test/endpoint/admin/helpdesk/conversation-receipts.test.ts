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
 * The caller's own read state on a conversation (#182 C5a, D-011 §6.4): it
 * only rises, never past the last message, and the list and the
 * conversation read it back as `readSeq` and `unread`.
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

const post = (id: string, headers: Record<string, string>, payload: unknown) =>
  app.inject({
    method: "POST",
    url: `${DESK}/${id}/receipts`,
    headers,
    payload: payload as object,
  });

async function world(n: number) {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  await thread(c.id, n, agent.id);
  return { a, t, agent, c };
}

describe("POST /admin/helpdesk/conversations/{id}/receipts — say how far the caller has read", () => {
  it("S1 204 · round-trip — stored, and read back by the conversation and the list", async () => {
    const { agent, c } = await world(5);
    const res = await post(c.id, agent.headers, { readSeq: 3 });
    expect(res.statusCode).toBe(204);
    expect(await readStateOf(c.id, agent.id)).toMatchObject({
      readSeq: 3,
      deliveredSeq: 3,
      userId: agent.id,
    });
    const detail = (
      await app.inject({ method: "GET", url: `${DESK}/${c.id}`, headers: agent.headers })
    ).json();
    expect(detail.conversation).toMatchObject({ readSeq: 3, unread: 2 });
    const listed = (await app.inject({ method: "GET", url: DESK, headers: agent.headers })).json();
    expect(listed.conversations[0]).toMatchObject({ readSeq: 3, unread: 2 });
  });

  it("S2 204 · round-trip — it only rises, and is held at lastSeq", async () => {
    const { agent, c } = await world(4);
    await post(c.id, agent.headers, { readSeq: 3 });
    await post(c.id, agent.headers, { readSeq: 1 });
    expect((await readStateOf(c.id, agent.id))?.readSeq).toBe(3);
    await post(c.id, agent.headers, { readSeq: 999 });
    expect((await readStateOf(c.id, agent.id))?.readSeq).toBe(4);
  });

  it("S3 204 · ownership — each operator's state is their own", async () => {
    const { a, t, agent, c } = await world(4);
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    await post(c.id, agent.headers, { readSeq: 4 });
    expect(await readStateOf(c.id, colleague.id)).toBeNull();
    const theirs = (
      await app.inject({ method: "GET", url: `${DESK}/${c.id}`, headers: colleague.headers })
    ).json();
    expect(theirs.conversation.unread).toBe(4);
  });

  it("S4 400 · validation — readSeq missing, and negative", async () => {
    const { agent, c } = await world(1);
    expectValidationError(await post(c.id, agent.headers, {}), "readSeq");
    expectValidationError(await post(c.id, agent.headers, { readSeq: -1 }), "readSeq");
  });

  it("S5 404 · notfound — another team's and another organisation's conversation: one 404, nothing written", async () => {
    const { a, agent } = await world(0);
    const other = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [other.id, elsewhere.id, "cm_missing"]) {
      expectError(await post(id, agent.headers, { readSeq: 1 }), 404, "NOT_FOUND");
    }
    expect(await prisma.helpdeskReadState.count()).toBe(0);
  });

  it("S6 404 · ownership — under `leads`, the unrouted conversation is not the agent's to mark", async () => {
    const a = await organization();
    const t = await team(a.id);
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const c = await conversation(a.id);
    expectError(await post(c.id, agent.headers, { readSeq: 0 }), 404, "NOT_FOUND");
  });

  it("S7 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "POST", url: `${DESK}/x/receipts` });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S8 403 · forbidden — neither work nor oversee, even when assigned; nothing written", async () => {
    const a = await organization();
    const op = await operator(app, a, ["helpdesk:reports"]);
    const c = await conversation(a.id, { assigneeId: op.id });
    expectError(await post(c.id, op.headers, { readSeq: 0 }), 403, "FORBIDDEN");
    expect(await prisma.helpdeskReadState.count()).toBe(0);
  });
});
