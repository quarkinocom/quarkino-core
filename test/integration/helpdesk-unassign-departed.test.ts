import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runDepartedSweep } =
  await import("../../src/services/helpdesk/routing/departed.service.js");
const { assign } = await import("../../src/services/helpdesk/routing/assignment.service.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { DESK_MODULES, auditOf, conversation, eventsOf, operator, organization, stored, team } =
  await import("../helpers/helpdesk-desk.js");

/**
 * `helpdesk.unassign-departed` (#182 C8, D-011 §10): what somebody who may no
 * longer work a conversation still owns goes back to its team's queue, through
 * the assignment service, as the system's move, and is routed again.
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

const ownerOf = async (id: string) => (await stored(id)).assigneeId;

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const x = await operator(app, a, ["helpdesk:work"], [t]);
  const open = await conversation(a.id, { departmentId: t.id, assigneeId: x.id });
  const unrouted = await conversation(a.id, { assigneeId: x.id });
  const closed = await conversation(a.id, { departmentId: t.id, assigneeId: x.id, isOpen: false });
  return { a, t, x, open, unrouted, closed };
}

describe("helpdesk.unassign-departed", () => {
  it("somebody who still works it keeps it: nothing moves", async () => {
    const { a, x, open, unrouted } = await world();
    expect(await runDepartedSweep({ organizationId: a.id, userId: x.id })).toEqual({
      checked: 2,
      released: 0,
    });
    expect(await ownerOf(open.id)).toBe(x.id);
    expect(await ownerOf(unrouted.id)).toBe(x.id);
  });

  it("a membership removed: every open conversation goes back, a closed one keeps its owner", async () => {
    const { a, x, open, unrouted, closed } = await world();
    await prisma.departmentMember.deleteMany({ where: { userId: x.id } });
    await prisma.membership.delete({
      where: { userId_organizationId: { userId: x.id, organizationId: a.id } },
    });
    await invalidateUser(x.id);
    expect(await runDepartedSweep({})).toEqual({ checked: 2, released: 2 });
    expect(await ownerOf(open.id)).toBeNull();
    expect(await ownerOf(unrouted.id)).toBeNull();
    expect(await ownerOf(closed.id)).toBe(x.id);
    const [event] = await eventsOf(open.id, "assignment");
    expect(event).toMatchObject({ authorType: "SYSTEM", event: { how: "unassign" } });
    const audited = await auditOf("helpdesk.conversation.released");
    expect(audited).toHaveLength(2);
    expect(audited[0]).toMatchObject({ actorId: null, metadata: { by: "system" } });
    // The team's one is routed again, not to whoever had it; the unrouted one has no team to route to.
    expect(add.mock.calls.map((c) => c[1])).toEqual([{ conversationId: open.id, notTo: x.id }]);
  });

  it("taken off the team: the team's conversation goes back, the unrouted one stays", async () => {
    const { t, x, open, unrouted } = await world();
    await prisma.departmentMember.delete({
      where: { departmentId_userId: { departmentId: t.id, userId: x.id } },
    });
    expect((await runDepartedSweep({})).released).toBe(1);
    expect(await ownerOf(open.id)).toBeNull();
    expect(await ownerOf(unrouted.id)).toBe(x.id);
  });

  it("a suspended membership, and a role without helpdesk:work, both count as gone", async () => {
    const { a, x, open } = await world();
    const t2 = await team(a.id);
    const y = await operator(app, a, ["helpdesk:oversee"], [t2]);
    const ys = await conversation(a.id, { departmentId: t2.id, assigneeId: y.id });
    await prisma.membership.update({
      where: { userId_organizationId: { userId: x.id, organizationId: a.id } },
      data: { status: "SUSPENDED" },
    });
    await invalidateUser(x.id);
    await runDepartedSweep({});
    expect(await ownerOf(open.id)).toBeNull();
    expect(await ownerOf(ys.id)).toBeNull();
  });

  it("narrowed to one person in one organisation, it leaves everybody else alone", async () => {
    const { x, open } = await world();
    const b = await organization();
    const tb = await team(b.id);
    const z = await operator(app, b, ["helpdesk:work"], [tb]);
    const theirs = await conversation(b.id, { departmentId: tb.id, assigneeId: z.id });
    await prisma.departmentMember.deleteMany({ where: { userId: { in: [x.id, z.id] } } });
    await runDepartedSweep({ organizationId: b.id, userId: z.id });
    expect(await ownerOf(theirs.id)).toBeNull();
    expect(await ownerOf(open.id)).toBe(x.id);
  });

  it("a conversation reassigned between the sweep's read and its release is left with its new owner", async () => {
    const { a, t, x, open } = await world();
    const y = await operator(app, a, ["helpdesk:work"], [t]);
    await prisma.departmentMember.delete({
      where: { departmentId_userId: { departmentId: t.id, userId: x.id } },
    });
    // The rendezvous: the sweep has read x as the owner and decided x may not
    // work it; before its release, a lead hands the conversation to y.
    const outcome = await runDepartedSweep(
      { organizationId: a.id, userId: x.id },
      {
        hooks: {
          beforeRelease: async (id) => {
            if (id === open.id) await assign(undefined, id, { assigneeId: y.id, by: "system" });
          },
        },
      },
    );
    expect(await ownerOf(open.id)).toBe(y.id);
    expect(outcome.released).toBe(0);
    const how = (await eventsOf(open.id, "assignment")).map(
      (e) => (e as { event: { how: string } }).event.how,
    );
    expect(how).toEqual(["assign"]);
  });
});
