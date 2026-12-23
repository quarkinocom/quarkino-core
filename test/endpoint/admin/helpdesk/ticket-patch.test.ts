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
  TICKETS,
  auditOf,
  clientId,
  conversation,
  eventsOf,
  liveChat,
  operator,
  organization,
  stored,
  team,
  thread,
  ticketOn,
  unroutedToLeads,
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
 * A ticket's fields (#182 C5b): status through C4's machine, priority and
 * subject, with `If-Match` on the ticket's `updatedAt`.
 */

const patch = (id: string, headers: Record<string, string>, payload: object, ifMatch: string) =>
  app.inject({
    method: "PATCH",
    url: `${TICKETS}/${id}`,
    headers: { ...headers, "if-match": ifMatch },
    payload,
  });

async function world(
  status: "NEW" | "OPEN" | "PENDING" | "ON_HOLD" | "SOLVED" | "CLOSED" = "OPEN",
) {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  const made = await ticketOn(c, status);
  return { a, t, agent, c, tag: `"${made.updatedAt.toISOString()}"` };
}

describe("PATCH /admin/helpdesk/tickets/{conversationId} — status, priority, subject", () => {
  it("S1 200 · round-trip — priority and subject: stored, read back, audited without the subject", async () => {
    const { agent, c, tag } = await world();
    const res = await patch(c.id, agent.headers, { priority: "HIGH", subject: "Locked out" }, tag);
    expect(res.statusCode).toBe(200);
    expect(res.json().ticket).toMatchObject({ priority: "HIGH", subject: "Locked out" });
    const [entry] = await auditOf("helpdesk.ticket.updated");
    expect(entry!.metadata).toMatchObject({
      changed: expect.arrayContaining(["priority", "subject"]),
      priority: { to: "HIGH" },
    });
    expect(JSON.stringify(entry!.metadata)).not.toContain("Locked out");
  });

  it.each([
    ["OPEN", "PENDING"],
    ["PENDING", "ON_HOLD"],
    ["ON_HOLD", "OPEN"],
    ["OPEN", "SOLVED"],
    ["SOLVED", "OPEN"],
  ] as const)(
    "S2 200 · round-trip — %s → %s, as C4's machine allows; the move recorded",
    async (from, to) => {
      const { agent, c, tag } = await world(from);
      const res = await patch(c.id, agent.headers, { status: to }, tag);
      expect(res.statusCode).toBe(200);
      expect(res.json().ticket.status).toBe(to);
      const moves = await eventsOf(c.id, "ticket_status");
      expect(moves.at(-1)!.event).toEqual({ type: "ticket_status", from, to });
    },
  );

  it("S3 200 · round-trip — SOLVED leaves the conversation open (C4); reopened, the move is recorded", async () => {
    const { agent, c, tag } = await world();
    const solved = await patch(c.id, agent.headers, { status: "SOLVED" }, tag);
    expect(solved.json().ticket.solvedAt).not.toBeNull();
    expect(await stored(c.id)).toMatchObject({ isOpen: true, closedAt: null });
    const reopened = await patch(
      c.id,
      agent.headers,
      { status: "OPEN" },
      `"${solved.json().ticket.updatedAt}"`,
    );
    expect(reopened.json().ticket.status).toBe("OPEN");
    const moves = await eventsOf(c.id, "ticket_status");
    expect(moves.at(-1)!.event).toEqual({ type: "ticket_status", from: "SOLVED", to: "OPEN" });
    expect(await stored(c.id)).toMatchObject({ isOpen: true, closedAt: null });
  });

  it("S4 409 · conflict — CLOSED is terminal: `helpdesk.invalid_transition`", async () => {
    const { agent, c, tag } = await world("CLOSED");
    const res = await patch(c.id, agent.headers, { status: "OPEN" }, tag);
    const envelope = expectError(res, 409, "CONFLICT");
    expect(envelope.key).toBe("helpdesk.invalid_transition");
  });

  it("S5 409 · conflict — a stale If-Match: `helpdesk.conflict`, nothing written", async () => {
    const { agent, c, tag } = await world();
    const first = await patch(c.id, agent.headers, { priority: "LOW" }, tag);
    expect(first.statusCode).toBe(200);
    const res = await patch(c.id, agent.headers, { priority: "URGENT" }, tag);
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.conflict");
    expect(
      (await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: c.id } })).priority,
    ).toBe("LOW");
  });

  it("S6 404 · notfound — a conversation with no ticket; another team's; another organisation's", async () => {
    const { a, agent, tag } = await world();
    const bare = await conversation(a.id, {
      departmentId: (await prisma.helpdeskConversation.findFirstOrThrow()).departmentId,
    });
    expect(
      expectError(await patch(bare.id, agent.headers, { priority: "LOW" }, tag), 404, "NOT_FOUND")
        .key,
    ).toBe("helpdesk.ticket_not_found");
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const c of [hidden, elsewhere]) {
      await ticketOn(c, "OPEN", 9);
      expect(
        expectError(await patch(c.id, agent.headers, { priority: "LOW" }, tag), 404, "NOT_FOUND")
          .key,
      ).toBe("helpdesk.conversation_not_found");
    }
  });

  it("S7 403 · forbidden — oversee alone; all_orgs with work on another organisation's", async () => {
    const { a, c, tag } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await patch(c.id, overseer.headers, { priority: "LOW" }, tag), 403, "FORBIDDEN");
    const wide = await operator(app, a, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id);
    await ticketOn(elsewhere, "OPEN");
    const res = await patch(elsewhere.id, wide.headers, { priority: "LOW" }, tag);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
  });

  it("S8 400 · validation — an empty body; NEW is not settable; no If-Match", async () => {
    const { agent, c, tag } = await world();
    expectValidationError(await patch(c.id, agent.headers, {}, tag));
    expectValidationError(await patch(c.id, agent.headers, { status: "NEW" }, tag), "status");
    const res = await app.inject({
      method: "PATCH",
      url: `${TICKETS}/${c.id}`,
      headers: agent.headers,
      payload: { priority: "LOW" },
    });
    expectError(res, 400);
  });

  it("S9 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "PATCH", url: `${TICKETS}/x`, payload: { priority: "LOW" } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
