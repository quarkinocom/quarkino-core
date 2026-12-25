import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, auditOf, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { CANNED, cannedReply } = await import("../../../helpers/helpdesk-canned.js");

/** Deleting a canned reply (#182 C11). */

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

const del = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "DELETE", url: `${CANNED}/${id}`, headers });

describe("DELETE /admin/helpdesk/canned-replies/{id} — delete a canned reply", () => {
  it("S1 204 · round-trip — an agent deletes their own; gone; not audited", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const r = await cannedReply(a.id, { ownerUserId: agent.id });
    expect((await del(r.id, agent.headers)).statusCode).toBe(204);
    expect(await prisma.helpdeskCannedReply.count()).toBe(0);
    expect(await auditOf("helpdesk.canned_reply.deleted")).toHaveLength(0);
    expectError(await del(r.id, agent.headers), 404, "NOT_FOUND");
  });

  it("S2 204 · happy — a configurer deletes a team's reply; audited with its title", async () => {
    const a = await organization();
    const t = await team(a.id);
    const configurer = await operator(app, a, ["helpdesk:configure"]);
    const r = await cannedReply(a.id, { departmentId: t.id, title: "Shipping" });
    expect((await del(r.id, configurer.headers)).statusCode).toBe(204);
    const [entry] = await auditOf("helpdesk.canned_reply.deleted");
    expect(entry).toMatchObject({
      targetId: r.id,
      metadata: { title: "Shipping", departmentId: t.id },
    });
  });

  it("S3 404 · notfound — another operator's own, another organisation's; both kept", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work", "helpdesk:configure"]);
    const colleague = await operator(app, a, ["helpdesk:work"]);
    const theirs = await cannedReply(a.id, { ownerUserId: colleague.id });
    const elsewhere = await cannedReply((await organization()).id);
    for (const id of [theirs.id, elsewhere.id])
      expectError(await del(id, agent.headers), 404, "NOT_FOUND");
    expect(await prisma.helpdeskCannedReply.count()).toBe(2);
  });

  it("S4 403 · forbidden — an agent and the organisation's reply; kept", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const r = await cannedReply(a.id);
    expectError(await del(r.id, agent.headers), 403, "FORBIDDEN");
    expect(await prisma.helpdeskCannedReply.count()).toBe(1);
  });

  it("S5 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "DELETE", url: `${CANNED}/x` }), 401, "UNAUTHORIZED");
  });

  it("S6 cascade — a team's deletion takes its replies; a personal reply goes with its owner's account", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"]);
    await cannedReply(a.id, { departmentId: t.id });
    await cannedReply(a.id, { ownerUserId: agent.id });
    const org = await cannedReply(a.id);
    await prisma.department.delete({ where: { id: t.id } });
    await prisma.user.delete({ where: { id: agent.id } });
    expect((await prisma.helpdeskCannedReply.findMany()).map((r) => r.id)).toEqual([org.id]);
  });
});
