import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK, DESK_MODULES, conversation, operator, organization, team, thread } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * The audit of a read that reached another organisation (D-011 §8.1, #182 C5a).
 *
 * Only `helpdesk:oversee@all_orgs` reaches past the acting organisation. One
 * conversation of another organisation (its detail, its thread) writes one
 * entry naming it and its organisation; a list or the counts over every
 * organisation write one entry per request naming the scope, never one per
 * conversation. A read in the acting organisation writes nothing.
 */

const ACTION = "authz.cross_organization_read";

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

const read = (url: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url, headers });
const entries = () => prisma.auditLog.findMany({ where: { action: ACTION } });

async function twoOrganisations() {
  const [a, b] = await Promise.all([organization(), organization()]);
  const wide = await operator(app, a, ["helpdesk:oversee@all_orgs"]);
  return { a, b, wide };
}

describe("a helpdesk read that reaches another organisation is audited (D-011 §8.1)", () => {
  it("S1 200 · audit — another organisation's conversation: one entry, naming it and its organisation", async () => {
    const { a, b, wide } = await twoOrganisations();
    const c = await conversation(b.id);
    const res = await read(`${DESK}/${c.id}`, wide.headers);
    expect(res.statusCode).toBe(200);
    const rows = await entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: wide.id,
      action: ACTION,
      targetType: "helpdesk_conversation",
      targetId: c.id,
      metadata: {
        permission: "helpdesk_conversations.view",
        scope: "all_orgs",
        model: "HelpdeskConversation",
        actingOrganizationId: a.id,
        organizationId: b.id,
        read: "conversation",
      },
    });
  });

  it("S2 200 · audit — another organisation's thread: one entry per request, `read: messages`", async () => {
    const { a, b, wide } = await twoOrganisations();
    const c = await conversation(b.id);
    await thread(c.id, 3, wide.id);
    expect((await read(`${DESK}/${c.id}/messages`, wide.headers)).statusCode).toBe(200);
    expect((await read(`${DESK}/${c.id}/messages?afterSeq=1`, wide.headers)).statusCode).toBe(200);
    const rows = await entries();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect.soft(row).toMatchObject({
        targetType: "helpdesk_conversation",
        targetId: c.id,
        metadata: { actingOrganizationId: a.id, organizationId: b.id, read: "messages" },
      });
    }
  });

  it("S3 200 · audit — a read in the acting organisation writes nothing, by the wide overseer or anyone", async () => {
    const { a, wide } = await twoOrganisations();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    const c = await conversation(a.id, { departmentId: t.id });
    await thread(c.id, 2, agent.id);
    for (const who of [wide, agent, overseer]) {
      expect.soft((await read(`${DESK}/${c.id}`, who.headers)).statusCode).toBe(200);
      expect.soft((await read(`${DESK}/${c.id}/messages`, who.headers)).statusCode).toBe(200);
    }
    for (const who of [agent, overseer]) {
      expect.soft((await read(DESK, who.headers)).statusCode).toBe(200);
      expect.soft((await read(`${DESK}/counts`, who.headers)).statusCode).toBe(200);
    }
    expect(await entries()).toEqual([]);
  });

  it("S4 200 · audit — a list over every organisation: one entry naming the scope, not one per conversation", async () => {
    const { a, b, wide } = await twoOrganisations();
    await Promise.all([conversation(a.id), conversation(b.id), conversation(b.id)]);
    const res = await read(DESK, wide.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(3);
    const rows = await entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: wide.id,
      targetType: "organization",
      targetId: a.id,
      metadata: {
        permission: "helpdesk_conversations.list",
        scope: "all_orgs",
        model: "HelpdeskConversation",
        actingOrganizationId: a.id,
        read: "list",
      },
    });
    expect(rows[0]!.metadata).not.toHaveProperty("organizationId");
  });

  it("S5 200 · audit — the counts over every organisation: one entry, `read: counts`", async () => {
    const { a, b, wide } = await twoOrganisations();
    await Promise.all([conversation(a.id), conversation(b.id)]);
    expect((await read(`${DESK}/counts`, wide.headers)).statusCode).toBe(200);
    const rows = await entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetType: "organization",
      targetId: a.id,
      metadata: { actingOrganizationId: a.id, read: "counts" },
    });
  });

  it("S6 404 · audit — a conversation nobody may see writes nothing", async () => {
    const [a, b] = await Promise.all([organization(), organization()]);
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    const c = await conversation(b.id);
    expect((await read(`${DESK}/${c.id}`, overseer.headers)).statusCode).toBe(404);
    expect((await read(`${DESK}/${c.id}/messages`, overseer.headers)).statusCode).toBe(404);
    expect(await entries()).toEqual([]);
  });
});
