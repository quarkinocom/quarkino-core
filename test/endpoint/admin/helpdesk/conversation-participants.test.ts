import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK, DESK_MODULES, auditOf, conversation, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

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

/** Following (#182 C5b, D-011 §4.6): a participant row never grants visibility. */

const follow = (id: string, headers: Record<string, string>, method: "POST" | "DELETE") =>
  app.inject({ method, url: `${DESK}/${id}/participants`, headers });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  return { a, t, agent, c };
}

describe("POST /admin/helpdesk/conversations/{id}/participants — follow", () => {
  it("S1 200 · round-trip — follow: the caller listed by name; a second follow changes nothing", async () => {
    const { agent, c } = await world();
    const res = await follow(c.id, agent.headers, "POST");
    expect(res.statusCode).toBe(200);
    expect(res.json().participants).toEqual([
      expect.objectContaining({
        role: "follower",
        user: expect.objectContaining({ id: agent.id }),
      }),
    ]);
    const again = (await follow(c.id, agent.headers, "POST")).json();
    expect(again.participants).toHaveLength(1);
    expect(await auditOf("helpdesk.conversation.followed")).toHaveLength(1);
  });

  it("S3 404 · ownership — following does not widen visibility: once off the team, the conversation is a 404", async () => {
    const { a, agent, c } = await world();
    await follow(c.id, agent.headers, "POST");
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { departmentId: (await team(a.id)).id },
    });
    expectError(
      await app.inject({ method: "GET", url: `${DESK}/${c.id}`, headers: agent.headers }),
      404,
      "NOT_FOUND",
    );
    expectError(await follow(c.id, agent.headers, "DELETE"), 404, "NOT_FOUND");
  });

  it("S4 404 · notfound — another organisation's", async () => {
    const { agent } = await world();
    const elsewhere = await conversation((await organization()).id);
    expectError(await follow(elsewhere.id, agent.headers, "POST"), 404, "NOT_FOUND");
    expect(await prisma.helpdeskParticipant.count()).toBe(0);
  });

  it("S5 403 · forbidden — oversee alone", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await follow(c.id, overseer.headers, "POST"), 403, "FORBIDDEN");
  });

  it("S6 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/participants` }),
      401,
      "UNAUTHORIZED",
    );
  });
});

describe("DELETE /admin/helpdesk/conversations/{id}/participants — unfollow", () => {
  it("S2 200 · round-trip — unfollow: the row goes; again, nothing changes", async () => {
    const { agent, c } = await world();
    await follow(c.id, agent.headers, "POST");
    expect((await follow(c.id, agent.headers, "DELETE")).json().participants).toEqual([]);
    expect((await follow(c.id, agent.headers, "DELETE")).statusCode).toBe(200);
    expect(await auditOf("helpdesk.conversation.unfollowed")).toHaveLength(1);
  });
});

describe("GET /admin/helpdesk/conversations/{id} — whether the caller follows it (#368)", () => {
  const following = async (id: string, headers: Record<string, string>) => {
    const res = await app.inject({ method: "GET", url: `${DESK}/${id}`, headers });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return res.json().conversation.following as unknown;
  };

  it("is the caller's own: a colleague who follows it does not make them follow", async () => {
    const { a, t, agent, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    expect(await following(c.id, agent.headers)).toBe(false);
    await follow(c.id, agent.headers, "POST");
    expect(await following(c.id, agent.headers)).toBe(true);
    expect(await following(c.id, colleague.headers)).toBe(false);
    await follow(c.id, agent.headers, "DELETE");
    expect(await following(c.id, agent.headers)).toBe(false);
  });

  it("does not read a mention as following", async () => {
    const { agent, c } = await world();
    await prisma.helpdeskParticipant.create({
      data: { conversationId: c.id, userId: agent.id, role: "mentioned" },
    });
    expect(await following(c.id, agent.headers)).toBe(false);
  });
});
