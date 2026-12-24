import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { DEPARTMENT_WORK } = await import("../../src/modules/kernel/public/department-work.js");
const { updateDepartment } = await import("../../src/services/department/department.service.js");
const { strategiesOf } = await import("../../src/services/strategies/registry.js");
const { assign } = await import("../../src/services/helpdesk/routing/assignment.service.js");
const { lockDepartment } =
  await import("../../src/repositories/department/department.repository.js");
const { DESK_MODULES, auditOf, conversation, eventsOf, operator, organization, stored, team } =
  await import("../helpers/helpdesk-desk.js");

/**
 * `kernel.departments.work` (#182 C8): the kernel asks every enabled module
 * what it still has open in a department before deactivating it, and moves it
 * when the deactivation names where. The helpdesk answers with its open
 * conversations, and moves them through its assignment service. Where nothing
 * routes to departments, the kernel's `none` holds nothing and a deactivation
 * is never refused.
 */

let app: FastifyInstance;
const add = (queues.helpdeskQueue as { add: ReturnType<typeof vi.fn> }).add;
const withHelpdesk = composeUnits(selectModules([...DESK_MODULES]).units);
// The kernel and none of the modules that hold work in departments.
const kernelOnly = composeUnits(selectModules(["content"]).units);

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

/** Until some backend of this database waits on a lock; fails after 10 s. */
async function waitForLockWait(): Promise<void> {
  for (let i = 0; i < 1000; i += 1) {
    const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row && row.n > 0n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("nothing waited on a lock");
}

describe("kernel.departments.work", () => {
  it("the kernel answers none, and the helpdesk answers with its conversations", () => {
    const keys = (c: typeof withHelpdesk) =>
      runInComposition(c, () => strategiesOf(DEPARTMENT_WORK).map((s) => s.key)).sort();
    expect(keys(withHelpdesk)).toEqual(["helpdesk", "none"]);
    expect(keys(kernelOnly)).toEqual(["none"]);
  });

  it("refuses to deactivate a team with open conversations, naming how many; closed ones do not count", async () => {
    const a = await organization();
    const t = await team(a.id);
    await conversation(a.id, { departmentId: t.id });
    await conversation(a.id, { departmentId: t.id });
    await conversation(a.id, { departmentId: t.id, isOpen: false });
    await runInComposition(withHelpdesk, async () => {
      await expect(updateDepartment(a.id, t.id, { isActive: false })).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "department.has_open_work",
        messageParams: { count: 2 },
      });
    });
    expect((await prisma.department.findUniqueOrThrow({ where: { id: t.id } })).isActive).toBe(
      true,
    );
  });

  it("with reassignTo: every open conversation moves there as the system's move, and is routed there", async () => {
    const a = await organization();
    const [from, to] = [await team(a.id), await team(a.id)];
    const onBoth = await operator(app, a, ["helpdesk:work"], [from, to]);
    const onlyHere = await operator(app, a, ["helpdesk:work"], [from]);
    const kept = await conversation(a.id, { departmentId: from.id, assigneeId: onBoth.id });
    const dropped = await conversation(a.id, { departmentId: from.id, assigneeId: onlyHere.id });
    const queued = await conversation(a.id, { departmentId: from.id });
    const closed = await conversation(a.id, { departmentId: from.id, isOpen: false });
    const result = await runInComposition(withHelpdesk, () =>
      updateDepartment(a.id, from.id, { isActive: false, reassignTo: to.id }),
    );
    expect(result.department.isActive).toBe(false);
    expect(result.reassigned).toEqual({ to: to.id, moved: 3 });
    expect(await stored(kept.id)).toMatchObject({ departmentId: to.id, assigneeId: onBoth.id });
    expect(await stored(dropped.id)).toMatchObject({ departmentId: to.id, assigneeId: null });
    expect(await stored(queued.id)).toMatchObject({ departmentId: to.id, assigneeId: null });
    expect(await stored(closed.id)).toMatchObject({ departmentId: from.id });
    const [event] = await eventsOf(queued.id, "assignment");
    expect(event).toMatchObject({ authorType: "SYSTEM", event: { how: "assign" } });
    // Settled after the commit: audited, and the two now unowned are routed in their new team.
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(3);
    expect(
      add.mock.calls.map((c) => (c[1] as { conversationId: string }).conversationId).sort(),
    ).toEqual([dropped.id, queued.id].sort());
  });

  it("a team with no open conversation deactivates without reassignTo", async () => {
    const a = await organization();
    const t = await team(a.id);
    await conversation(a.id, { departmentId: t.id, isOpen: false });
    const result = await runInComposition(withHelpdesk, () =>
      updateDepartment(a.id, t.id, { isActive: false }),
    );
    expect(result.department.isActive).toBe(false);
    expect(result.reassigned).toBeNull();
  });

  it("where nothing routes to departments, the kernel's none holds nothing: never refused", async () => {
    const a = await organization();
    const t = await team(a.id);
    await conversation(a.id, { departmentId: t.id });
    const result = await runInComposition(kernelOnly, () =>
      updateDepartment(a.id, t.id, { isActive: false }),
    );
    expect(result.department.isActive).toBe(false);
  });

  it.each([
    ["without a deactivation", (to: string) => ({ name: { en: "X" }, reassignTo: to })],
    [
      "naming the same team",
      (_to: string, self: string) => ({ isActive: false, reassignTo: self }),
    ],
    [
      "naming an inactive team",
      (to: string) => ({ isActive: false, reassignTo: `${to}-inactive` }),
    ],
    [
      "naming another organisation's team",
      (to: string) => ({ isActive: false, reassignTo: `${to}-other` }),
    ],
  ])("reassignTo %s is 422 on reassignTo, and nothing moves", async (_what, body) => {
    const a = await organization();
    const [from, to] = [await team(a.id), await team(a.id)];
    const inactive = await team(a.id);
    await prisma.department.update({ where: { id: inactive.id }, data: { isActive: false } });
    const other = await team((await organization()).id);
    const c = await conversation(a.id, { departmentId: from.id });
    const target = (id: string) =>
      id.endsWith("-inactive") ? inactive.id : id.endsWith("-other") ? other.id : id;
    const raw = body(to.id, from.id);
    const input = { ...raw, reassignTo: target(raw.reassignTo) };
    await runInComposition(withHelpdesk, async () => {
      await expect(updateDepartment(a.id, from.id, input)).rejects.toMatchObject({
        statusCode: 422,
        messageKey: "department.reassign_target_invalid",
      });
    });
    expect(await stored(c.id)).toMatchObject({ departmentId: from.id });
    expect((await prisma.department.findUniqueOrThrow({ where: { id: from.id } })).isActive).toBe(
      true,
    );
  });

  it("a move onto a team being deactivated waits for the deactivation, then is refused; nothing lands there", async () => {
    const a = await organization();
    const [from, onto] = [await team(a.id), await team(a.id)];
    const c = await conversation(a.id, { departmentId: from.id });
    // The deactivation, as the kernel's: the team's row FOR UPDATE, then the
    // write, held open until the move is seen waiting on it.
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const deactivation = prisma.$transaction(
      async (tx) => {
        await lockDepartment(tx, a.id, onto.id);
        await tx.department.update({ where: { id: onto.id }, data: { isActive: false } });
        holding();
        await gate;
      },
      { timeout: 20_000 },
    );
    await held;
    const move = runInComposition(withHelpdesk, () =>
      assign(undefined, c.id, { departmentId: onto.id, by: "system" }),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    // The rendezvous: the move is waiting on a lock, not merely started.
    await waitForLockWait();
    finish();
    await deactivation;
    expect(await move).toMatchObject({
      statusCode: 422,
      messageKey: "helpdesk.department_inactive",
    });
    expect(await stored(c.id)).toMatchObject({ departmentId: from.id });
    expect(await prisma.helpdeskConversation.count({ where: { departmentId: onto.id } })).toBe(0);
  });

  it("an operator's new ticket onto a team being deactivated waits for it, then is refused; nothing lands there", async () => {
    const a = await organization();
    const onto = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [onto]);
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const deactivation = prisma.$transaction(
      async (tx) => {
        await lockDepartment(tx, a.id, onto.id);
        await tx.department.update({ where: { id: onto.id }, data: { isActive: false } });
        holding();
        await gate;
      },
      { timeout: 20_000 },
    );
    await held;
    const opening = app.inject({
      method: "POST",
      url: "/admin/helpdesk/tickets",
      headers: agent.headers,
      payload: {
        requester: { email: "caller@x.test" },
        subject: "Cannot log in",
        body: "The code never arrives.",
        departmentId: onto.id,
        clientMessageId: randomUUID(),
      },
    });
    // The rendezvous: the ticket is waiting on a lock, not merely started.
    await waitForLockWait();
    finish();
    await deactivation;
    const res = await opening;
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.key).toBe("helpdesk.department_inactive");
    expect(await prisma.helpdeskConversation.count({ where: { departmentId: onto.id } })).toBe(0);
  });
});
