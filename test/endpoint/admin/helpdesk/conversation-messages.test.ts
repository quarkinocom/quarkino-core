import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  conversation,
  formTicket,
  operator,
  organization,
  team,
  thread,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");
const { prisma } = await import("../../../helpers/db.js");

/**
 * A conversation's thread, for an operator (#182 C5a): every message by `seq`,
 * notes included, read forward from a point, back from one, or the newest.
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

const read = (id: string, headers: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `${DESK}/${id}/messages${query}`, headers });
const seqs = (body: { messages: { seq: number }[] }) => body.messages.map((m) => m.seq);

async function world(n: number) {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  await thread(c.id, n, agent.id);
  return { a, t, agent, c };
}

describe("GET /admin/helpdesk/conversations/{id}/messages — a conversation's messages, notes included", () => {
  it("S1 200 · happy — the newest page, oldest first, with the notes and who wrote them", async () => {
    const { agent, c } = await world(4);
    const res = await read(c.id, agent.headers);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ lastSeq: 4, hasMore: false });
    expect(seqs(body)).toEqual([1, 2, 3, 4]);
    expect(body.messages[1]).toMatchObject({
      visibility: "INTERNAL",
      publicSeq: null,
      authorType: "AGENT",
      author: { id: agent.id },
      body: "note 2",
    });
    expect(body.messages[0]).toMatchObject({ visibility: "PUBLIC", publicSeq: 1, author: null });
    expect(Object.keys(body.messages[0])).not.toContain("publishedAt");
  });

  it("S2 200 · list — afterSeq reads forward with hasMore; beforeSeq reads back; both bound it", async () => {
    const { agent, c } = await world(7);
    const forward = (await read(c.id, agent.headers, "?afterSeq=2&limit=3")).json();
    expect(seqs(forward)).toEqual([3, 4, 5]);
    expect(forward.hasMore).toBe(true);
    const tail = (await read(c.id, agent.headers, "?afterSeq=5&limit=3")).json();
    expect(seqs(tail)).toEqual([6, 7]);
    expect(tail.hasMore).toBe(false);
    const back = (await read(c.id, agent.headers, "?beforeSeq=5&limit=2")).json();
    expect(seqs(back)).toEqual([3, 4]);
    expect(back.hasMore).toBe(true);
    const between = (await read(c.id, agent.headers, "?afterSeq=1&beforeSeq=4")).json();
    expect(seqs(between)).toEqual([2, 3]);
    const newest = (await read(c.id, agent.headers, "?limit=2")).json();
    expect(seqs(newest)).toEqual([6, 7]);
    expect(newest.hasMore).toBe(true);
  });

  it("S3 200 · list — the empty thread, and a point past the end", async () => {
    const { agent, c } = await world(0);
    expect((await read(c.id, agent.headers)).json()).toEqual({
      messages: [],
      lastSeq: 0,
      hasMore: false,
    });
    expect((await read(c.id, agent.headers, "?afterSeq=10")).json().messages).toEqual([]);
  });

  it("S4 400 · validation — a limit over 100, and a negative seq", async () => {
    const { agent, c } = await world(0);
    expectValidationError(await read(c.id, agent.headers, "?limit=101"), "limit");
    expectValidationError(await read(c.id, agent.headers, "?afterSeq=-1"), "afterSeq");
  });

  it("S5 404 · notfound — another team's, another organisation's and a missing conversation are one 404", async () => {
    const { a, agent } = await world(0);
    const other = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    await thread(other.id, 2, agent.id);
    const missing = await read("cm_missing", agent.headers);
    expectError(missing, 404, "NOT_FOUND");
    for (const id of [other.id, elsewhere.id]) {
      const res = await read(id, agent.headers);
      expect(res.json()).toEqual(missing.json());
    }
  });

  it("S6 404 · ownership — `leads` hides the unrouted thread from an agent who leads nothing", async () => {
    const a = await organization();
    const t = await team(a.id);
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const lead = await operator(app, a, ["helpdesk:work"], [t], { lead: true });
    const unrouted = await conversation(a.id);
    expect((await read(unrouted.id, agent.headers)).statusCode).toBe(404);
    expect((await read(unrouted.id, lead.headers)).statusCode).toBe(200);
  });

  it("S9 200 · pii — a signed-in requester's message names no account; the desk calls them what they gave the organisation", async () => {
    const a = await organization();
    const seller = await operator(app, a, ["helpdesk:oversee"]);
    const u = await prisma.user.create({
      data: { email: "u@x.test", firstName: "Global", lastName: "Account" },
    });
    const id = await formTicket(a.id, u.id, "Local");
    const res = await read(id, seller.headers);
    expect(res.statusCode).toBe(200);
    const [first] = res.json().messages;
    expect(first).toMatchObject({ authorType: "REQUESTER", author: null });
    expect(res.body).not.toMatch(/Global|Account/);
    const detail = await app.inject({
      method: "GET",
      url: `${DESK}/${id}`,
      headers: seller.headers,
    });
    expect(detail.json().conversation.requesterName).toBe("Local");
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "GET", url: `${DESK}/x/messages` }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S8 403 · forbidden — neither work nor oversee", async () => {
    const a = await organization();
    const op = await operator(app, a, ["helpdesk:reports"]);
    const c = await conversation(a.id, { assigneeId: op.id });
    expectError(await read(c.id, op.headers), 403, "FORBIDDEN");
  });
});
