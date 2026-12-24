import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { expectPersisted } from "../../../helpers/round-trip.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { beat } = await import("../../../../src/services/helpdesk/routing/presence.service.js");

/**
 * The status an operator declares (#182 C8, D-011 §5.5): ONLINE, AWAY or
 * OFFLINE, per organisation, on their profile. Going ONLINE while present asks
 * routing to pass over their teams.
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

const URL = "/admin/helpdesk/me/status";
const put = (headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: "PUT", url: URL, headers, payload: payload as object });

describe("PUT /admin/helpdesk/me/status — declare ONLINE, AWAY or OFFLINE", () => {
  it("S1 200 · round-trip — the first declaration creates the profile; GET reads it back", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const res = await put(agent.headers, { status: "AWAY" });
    expect(res.statusCode).toBe(200);
    expect(res.json().agent).toMatchObject({ status: "AWAY", available: false });
    await expectPersisted(
      "helpdeskAgentProfile",
      { organizationId: a.id, userId: agent.id },
      { status: "AWAY" },
    );
    const me = await app.inject({
      method: "GET",
      url: "/admin/helpdesk/me",
      headers: agent.headers,
    });
    expect(me.json().agent.status).toBe("AWAY");
    expect(me.json().agent.statusChangedAt).toBe(res.json().agent.statusChangedAt);
  });

  it("S2 200 · happy — the same status again keeps when it began; another one moves it", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    const first = (await put(agent.headers, { status: "OFFLINE" })).json().agent;
    await new Promise((r) => setTimeout(r, 5));
    const again = (await put(agent.headers, { status: "OFFLINE" })).json().agent;
    expect(again.statusChangedAt).toBe(first.statusChangedAt);
    const moved = (await put(agent.headers, { status: "AWAY" })).json().agent;
    expect(Date.parse(moved.statusChangedAt)).toBeGreaterThan(Date.parse(first.statusChangedAt));
  });

  it("S3 200 · happy — ONLINE while present is available and routes the caller's teams; ONLINE again does not", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    await beat(a.id, agent.id);
    const res = await put(agent.headers, { status: "ONLINE" });
    expect(res.json().agent).toMatchObject({ status: "ONLINE", present: true, available: true });
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { organizationId: a.id, departmentId: t.id },
      expect.objectContaining({ jobId: `route-dept-${t.id}` }),
    );
    add.mockClear();
    await put(agent.headers, { status: "ONLINE" });
    expect(add).not.toHaveBeenCalled();
  });

  it("S4 200 · happy — ONLINE with no heartbeat is not available, and routes nothing", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const res = await put(agent.headers, { status: "ONLINE" });
    expect(res.json().agent).toMatchObject({ status: "ONLINE", present: false, available: false });
    expect(add).not.toHaveBeenCalled();
  });

  it("S5 200 · ownership — a status is per organisation: declaring here leaves the other alone", async () => {
    const [a, b] = [await organization(), await organization()];
    const agent = await operator(app, a, ["helpdesk:work"]);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: b.id, userId: agent.id, status: "ONLINE" },
    });
    await put(agent.headers, { status: "AWAY" });
    await expectPersisted(
      "helpdeskAgentProfile",
      { organizationId: b.id, userId: agent.id },
      { status: "ONLINE" },
    );
  });

  it("S6 400 · validation — an unknown status, and none", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectValidationError(await put(agent.headers, { status: "BUSY" }), "status");
    expectValidationError(await put(agent.headers, {}), "status");
  });

  it("S7 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "PUT", url: URL, payload: { status: 1 } });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S8 403 · forbidden — without helpdesk:work; nothing written", async () => {
    const a = await organization();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await put(overseer.headers, { status: "ONLINE" }), 403, "FORBIDDEN");
    expect(await prisma.helpdeskAgentProfile.count()).toBe(0);
  });
});
