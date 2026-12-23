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

/** Spam (#182 C5b): `helpdesk:moderate` marks it, or takes the mark off; audited. */

const spam = (id: string, headers: Record<string, string>, payload: object = {}) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/spam`, headers, payload });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const moderator = await operator(app, a, ["helpdesk:work", "helpdesk:moderate"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  return { a, t, moderator, c };
}

describe("POST /admin/helpdesk/conversations/{id}/spam — mark it spam, or not", () => {
  it("S1 200 · round-trip — marked, read back, audited; marking again writes nothing", async () => {
    const { moderator, c } = await world();
    const res = await spam(c.id, moderator.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({ isSpam: true, version: 1 });
    await spam(c.id, moderator.headers, { isSpam: true });
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).version,
    ).toBe(1);
    const entries = await auditOf("helpdesk.conversation.spam_marked");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorId: moderator.id, metadata: { isSpam: true } });
  });

  it("S2 200 · round-trip — the mark taken off by mistake's undo", async () => {
    const { moderator, c } = await world();
    await spam(c.id, moderator.headers);
    expect(
      (await spam(c.id, moderator.headers, { isSpam: false })).json().conversation.isSpam,
    ).toBe(false);
    expect(await auditOf("helpdesk.conversation.spam_marked")).toHaveLength(2);
  });

  it("S3 403 · forbidden — work alone", async () => {
    const { a, t, c } = await world();
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    expectError(await spam(c.id, agent.headers), 403, "FORBIDDEN");
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).isSpam,
    ).toBe(false);
  });

  it("S4 404 · notfound — another team's, another organisation's", async () => {
    const { a, moderator } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [hidden.id, elsewhere.id]) {
      expectError(await spam(id, moderator.headers), 404, "NOT_FOUND");
    }
  });

  it("S5 200 · audit — `oversee@all_orgs` with moderate marks another organisation's, logged there", async () => {
    const a = await organization();
    const b = await organization();
    const wide = await operator(app, a, ["helpdesk:moderate", "helpdesk:oversee@all_orgs"]);
    const c = await conversation(b.id);
    expect((await spam(c.id, wide.headers)).statusCode).toBe(200);
    const [entry] = await auditOf("helpdesk.conversation.spam_marked");
    expect(entry).toMatchObject({ organizationId: b.id, metadata: { actingOrganizationId: a.id } });
  });

  it("S6 400 · validation — isSpam not a boolean", async () => {
    const { moderator, c } = await world();
    expectValidationError(await spam(c.id, moderator.headers, { isSpam: "yes" }), "isSpam");
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "POST", url: `${DESK}/x/spam` }), 401, "UNAUTHORIZED");
  });
});
