import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { HEARTBEAT_TTL_SECONDS, presenceKey, presenceStore, presentAmong } =
  await import("../../../../src/services/helpdesk/routing/presence.service.js");

/**
 * The heartbeat (#182 C8, D-011 §5.5): `hd:presence:<orgId>:<userId>` in
 * Redis for 75 s, never the database; one per 10 s; the first one of a
 * stretch while ONLINE asks routing to pass over the caller's teams.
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

const URL = "/admin/helpdesk/me/heartbeat";
const post = (headers: Record<string, string>) => app.inject({ method: "POST", url: URL, headers });

describe("POST /admin/helpdesk/me/heartbeat — keep the caller present", () => {
  it("S1 204 · round-trip — present at once, in Redis with a 75 s life, and nothing in the database", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const res = await post(agent.headers);
    expect(res.statusCode).toBe(204);
    expect((await presentAmong(a.id, [agent.id])).has(agent.id)).toBe(true);
    const me = (
      await app.inject({ method: "GET", url: "/admin/helpdesk/me", headers: agent.headers })
    ).json();
    expect(me.agent.present).toBe(true);
    expect(await prisma.helpdeskAgentProfile.count()).toBe(0);
    const ttl = await presenceStore()!.ttl(presenceKey(a.id, agent.id));
    // The design's figure, pinned as a number: 75 s outlives a hidden tab's throttled timer.
    expect(HEARTBEAT_TTL_SECONDS).toBe(75);
    expect(ttl).toBeGreaterThan(70);
    expect(ttl).toBeLessThanOrEqual(75);
  });

  it("S2 204 · happy — the first beat while ONLINE routes each of the caller's teams; one while AWAY does not", async () => {
    const a = await organization();
    const [t1, t2] = [await team(a.id), await team(a.id)];
    const online = await operator(app, a, ["helpdesk:work"], [t1, t2]);
    const away = await operator(app, a, ["helpdesk:work"], [t1]);
    await prisma.helpdeskAgentProfile.createMany({
      data: [
        { organizationId: a.id, userId: online.id, status: "ONLINE" },
        { organizationId: a.id, userId: away.id, status: "AWAY" },
      ],
    });
    expect((await post(online.headers)).statusCode).toBe(204);
    expect((await post(away.headers)).statusCode).toBe(204);
    const routed = add.mock.calls.map((call) => call[1]);
    expect(routed).toEqual(
      expect.arrayContaining([
        { organizationId: a.id, departmentId: t1.id },
        { organizationId: a.id, departmentId: t2.id },
      ]),
    );
    expect(routed).toHaveLength(2);
    expect(add.mock.calls[0]![2]).toMatchObject({ jobId: expect.stringMatching(/^route-dept-/) });
  });

  it("S3 429 · ratelimit — a second beat within 10 s is refused with Retry-After, and does not route again", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: agent.id, status: "ONLINE" },
    });
    await post(agent.headers);
    add.mockClear();
    const refused = await post(agent.headers);
    expect(expectError(refused, 429, "RATE_LIMITED").key).toBe("helpdesk.heartbeat_too_frequent");
    expect(refused.headers["retry-after"]).toBeDefined();
    expect(add).not.toHaveBeenCalled();
  });

  it("S4 204 · ownership — a beat here keeps the caller present here only", async () => {
    const [a, b] = [await organization(), await organization()];
    const agent = await operator(app, a, ["helpdesk:work"]);
    await post(agent.headers);
    expect((await presentAmong(b.id, [agent.id])).size).toBe(0);
  });

  it("S5 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "POST", url: URL, payload: { x: 1 } });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S6 403 · forbidden — without helpdesk:work", async () => {
    const a = await organization();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await post(overseer.headers), 403, "FORBIDDEN");
    expect((await presentAmong(a.id, [overseer.id])).size).toBe(0);
  });
});
