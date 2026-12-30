import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK, DESK_MODULES, conversation, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

/** The teams a conversation may be moved to: what the assignment accepts, and no other. */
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

const list = (headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: "/admin/helpdesk/departments", headers });

describe("GET /admin/helpdesk/departments — the teams to hand a conversation to", () => {
  it("🔴 S1 S2 an agent without departments.list reads every active team by name, in order, and the assignment accepts exactly those", async () => {
    const org = await organization();
    const other = await organization();
    const [support, billing, closed] = [
      await team(org.id, "support"),
      await team(org.id, "billing"),
      await team(org.id, "closed"),
    ];
    await prisma.department.update({
      where: { id: billing.id },
      data: { sortOrder: 5, name: { en: "Billing", fa: "مالی" } },
    });
    await prisma.department.update({ where: { id: closed.id }, data: { isActive: false } });
    const theirs = await team(other.id);
    const agent = await operator(app, org, ["helpdesk:work"], [support]);

    const res = await list(agent.headers);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      departments: [
        { id: support.id, name: { en: "Team" } },
        { id: billing.id, name: { en: "Billing", fa: "مالی" } },
      ],
    });

    const lead = await operator(app, org, ["helpdesk:work", "helpdesk:assign"], [support]);
    const sent = async (departmentId: string) => {
      const c = await conversation(org.id, { departmentId: support.id });
      const moved = await app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/assign`,
        headers: lead.headers,
        payload: { departmentId, note: "yours" },
      });
      return moved.statusCode;
    };
    expect(await sent(billing.id)).toBe(200);
    expect([await sent(closed.id), await sent(theirs.id)]).toEqual([422, 422]);
  });

  it("S3 an organisation with none: an empty list", async () => {
    const org = await organization();
    const agent = await operator(app, org, ["helpdesk:work"]);
    expect((await list(agent.headers)).json()).toEqual({ departments: [] });
  });

  it("S4 S5 401 without a session; 403 for who works no conversation", async () => {
    expectError(await list(), 401, "UNAUTHORIZED");
    const org = await organization();
    for (const grant of ["helpdesk:oversee", "departments:manage"] as const) {
      const actor = await operator(app, org, [grant]);
      expectError(await list(actor.headers), 403, "FORBIDDEN");
    }
  });
});
