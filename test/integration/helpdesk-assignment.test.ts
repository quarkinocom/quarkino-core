import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { assign, claim, settleMove, unassign } =
  await import("../../src/services/helpdesk/routing/assignment.service.js");
const { DESK_MODULES, auditOf, conversation, eventsOf, operator, organization, stored, team } =
  await import("../helpers/helpdesk-desk.js");

/**
 * The assignment service as routing (C8) calls it (#182 C5b): `by: "system"`,
 * inside the caller's transaction, settled after the caller commits. The
 * operator's half is proved through the routes, in
 * `test/endpoint/admin/helpdesk/conversation-{claim,release,assign}.test.ts`.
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

async function world() {
  const a = await organization();
  const [t1, t2] = [await team(a.id), await team(a.id)];
  const agent = await operator(app, a, ["helpdesk:work"], [t1]);
  const c = await conversation(a.id, { departmentId: t1.id });
  return { a, t1, t2, agent, c };
}

describe("assignment.service — the system's moves", () => {
  it("assigns inside the caller's transaction: nothing published or audited until settled", async () => {
    const { agent, c } = await world();
    const move = await prisma.$transaction((tx) =>
      assign(tx, c.id, { assigneeId: agent.id, by: "system", onlyIfUnassigned: true }),
    );
    expect(move).toMatchObject({ changed: true, by: "system", to: { assigneeId: agent.id } });
    expect((await stored(c.id)).assigneeId).toBe(agent.id);
    const [event] = await eventsOf(c.id, "assignment");
    expect(event).toMatchObject({
      authorType: "SYSTEM",
      channel: "system",
      visibility: "INTERNAL",
    });
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(0);
    await settleMove(move);
    const [entry] = await auditOf("helpdesk.conversation.assigned");
    expect(entry).toMatchObject({ actorId: null, metadata: { by: "system", how: "assign" } });
  });

  it("rolls back with the caller: a failed transaction leaves no owner and no event", async () => {
    const { agent, c } = await world();
    await expect(
      prisma.$transaction(async (tx) => {
        await assign(tx, c.id, { assigneeId: agent.id, by: "system" });
        throw new Error("the caller's own failure");
      }),
    ).rejects.toThrow("the caller's own failure");
    expect((await stored(c.id)).assigneeId).toBeNull();
    expect(await eventsOf(c.id, "assignment")).toHaveLength(0);
  });

  it("onlyIfUnassigned: a hand-out loses to a claim that came first (409 already_claimed)", async () => {
    const { a, t1, agent, c } = await world();
    const other = await operator(app, a, ["helpdesk:work"], [t1]);
    await claim(undefined, c.id, { by: { userId: other.id } });
    await expect(
      assign(undefined, c.id, { assigneeId: agent.id, by: "system", onlyIfUnassigned: true }),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "helpdesk.already_claimed" });
    expect((await stored(c.id)).assigneeId).toBe(other.id);
  });

  it("the system moves teams without a note, and still refuses an ineligible person", async () => {
    const { t2, agent, c } = await world();
    const moved = await assign(undefined, c.id, { departmentId: t2.id, by: "system" });
    expect(moved.to).toEqual({ assigneeId: null, departmentId: t2.id });
    await expect(
      assign(undefined, c.id, { assigneeId: agent.id, by: "system" }),
    ).rejects.toMatchObject({ statusCode: 422, messageKey: "helpdesk.assignee_not_eligible" });
  });

  it("the system may unassign a closed conversation (an owner who left): no event, still audited", async () => {
    const { agent, c } = await world();
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { assigneeId: agent.id, isOpen: false, closedAt: new Date() },
    });
    const move = await unassign(undefined, c.id, { by: "system" });
    expect(move).toMatchObject({ changed: true, event: null });
    expect((await stored(c.id)).assigneeId).toBeNull();
    expect(await auditOf("helpdesk.conversation.released")).toHaveLength(1);
  });

  it("a move to where it already is writes nothing", async () => {
    const { t1, c } = await world();
    const move = await assign(undefined, c.id, { departmentId: t1.id, by: "system" });
    expect(move.changed).toBe(false);
    expect((await stored(c.id)).version).toBe(0);
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(0);
  });
});
