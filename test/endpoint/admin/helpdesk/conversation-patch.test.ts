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

/** Tags (#182 C5b), with `If-Match` on the conversation's `version`. */

const patch = (id: string, headers: Record<string, string>, payload: object, ifMatch?: string) =>
  app.inject({
    method: "PATCH",
    url: `${DESK}/${id}`,
    headers: { ...headers, ...(ifMatch !== undefined ? { "if-match": ifMatch } : {}) },
    payload,
  });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id, tags: ["old"] });
  return { a, t, agent, c };
}

describe("PATCH /admin/helpdesk/conversations/{id} — replace its tags", () => {
  it("S1 200 · round-trip — normalised, stored, version raised, read back, audited before and after", async () => {
    const { agent, c } = await world();
    const res = await patch(c.id, agent.headers, { tags: [" VIP ", "billing", "vip"] }, '"0"');
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({ tags: ["vip", "billing"], version: 1 });
    const read = (
      await app.inject({ method: "GET", url: `${DESK}/${c.id}`, headers: agent.headers })
    ).json();
    expect(read.conversation.tags).toEqual(["vip", "billing"]);
    const [entry] = await auditOf("helpdesk.conversation.updated");
    expect(entry).toMatchObject({ metadata: { tags: { from: ["old"], to: ["vip", "billing"] } } });
  });

  it("S2 409 · conflict — a stale version: `helpdesk.conflict`, nothing written", async () => {
    const { agent, c } = await world();
    await patch(c.id, agent.headers, { tags: ["a"] }, "0");
    const res = await patch(c.id, agent.headers, { tags: ["b"] }, "0");
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.conflict");
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).tags,
    ).toEqual(["a"]);
  });

  it("S3 200 · round-trip — a message arriving after the read does not stale the version", async () => {
    const { agent, c } = await world();
    await thread(c.id, 2, agent.id);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).version,
    ).toBe(0);
    expect((await patch(c.id, agent.headers, { tags: ["x"] }, "0")).statusCode).toBe(200);
  });

  it("S4 400 · validation — no If-Match; a malformed one; too many tags; an empty tag", async () => {
    const { agent, c } = await world();
    expectError(await patch(c.id, agent.headers, { tags: ["a"] }), 400);
    expectError(await patch(c.id, agent.headers, { tags: ["a"] }, "yesterday"), 400);
    const many = Array.from({ length: 21 }, (_, i) => `t${i}`);
    expectValidationError(await patch(c.id, agent.headers, { tags: many }, "0"), "tags");
    expectValidationError(await patch(c.id, agent.headers, { tags: [""] }, "0"));
  });

  it("S5 404 · notfound — another team's, another organisation's", async () => {
    const { a, agent } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [hidden.id, elsewhere.id]) {
      expectError(await patch(id, agent.headers, { tags: ["x"] }, "0"), 404, "NOT_FOUND");
    }
  });

  it("S6 403 · forbidden — oversee alone; all_orgs on another organisation's", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await patch(c.id, overseer.headers, { tags: ["x"] }, "0"), 403, "FORBIDDEN");
    const wide = await operator(app, a, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id);
    const res = await patch(elsewhere.id, wide.headers, { tags: ["x"] }, "0");
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "PATCH", url: `${DESK}/x`, payload: { tags: [] } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
