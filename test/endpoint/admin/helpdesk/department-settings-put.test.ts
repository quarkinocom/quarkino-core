import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { expectPersisted } from "../../../helpers/round-trip.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, auditOf, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * A department's helpdesk settings, written (#182 C8): the routing strategy,
 * one of those the instance composes, audited, and a move to an automatic one
 * routes what is waiting at once.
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

const url = (id: string) => `/admin/helpdesk/departments/${id}/settings`;
const put = (id: string, headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: "PUT", url: url(id), headers, payload: payload as object });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const admin = await operator(app, a, ["helpdesk:configure"]);
  return { a, t, admin };
}

describe("PUT /admin/helpdesk/departments/{id}/settings — set how a team's queue is routed", () => {
  it("S1 200 · round-trip — the first write creates the row; GET reads it back; audited; routes the team", async () => {
    const { a, t, admin } = await world();
    const res = await put(t.id, admin.headers, { routingStrategy: "round_robin" });
    expect(res.statusCode).toBe(200);
    expect(res.json().settings).toMatchObject({
      departmentId: t.id,
      routingStrategy: "round_robin",
    });
    await expectPersisted(
      "helpdeskDepartmentSettings",
      { organizationId: a.id, departmentId: t.id },
      { routingStrategy: "round_robin" },
    );
    const back = await app.inject({ method: "GET", url: url(t.id), headers: admin.headers });
    expect(back.json().settings).toEqual(res.json().settings);
    const [entry] = await auditOf("helpdesk.department_settings.updated");
    expect(entry).toMatchObject({
      actorId: admin.id,
      targetId: t.id,
      organizationId: a.id,
      metadata: { routingStrategy: { from: "manual", to: "round_robin" } },
    });
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { organizationId: a.id, departmentId: t.id },
      expect.objectContaining({ jobId: `route-dept-${t.id}` }),
    );
  });

  it("S2 200 · happy — back to manual routes nothing; the same strategy again is not audited again", async () => {
    const { t, admin } = await world();
    await put(t.id, admin.headers, { routingStrategy: "least_loaded" });
    await put(t.id, admin.headers, { routingStrategy: "least_loaded" });
    expect(await auditOf("helpdesk.department_settings.updated")).toHaveLength(1);
    add.mockClear();
    const res = await put(t.id, admin.headers, { routingStrategy: "manual" });
    expect(res.json().settings.routingStrategy).toBe("manual");
    expect(add).not.toHaveBeenCalled();
    expect(await auditOf("helpdesk.department_settings.updated")).toHaveLength(2);
  });

  it("S3 422 · validation — a strategy this instance does not compose, on routingStrategy; nothing written", async () => {
    const { t, admin } = await world();
    const res = await put(t.id, admin.headers, { routingStrategy: "by_the_moon" });
    const envelope = expectFieldValidationError(res, "routingStrategy");
    expect(envelope.key).toBe("helpdesk.routing_strategy_unknown");
    expect(envelope.details?.fields?.routingStrategy).toContain("by_the_moon");
    expect(await prisma.helpdeskDepartmentSettings.count()).toBe(0);
  });

  it("S4 400 · validation — no strategy, a malformed one, an unknown field", async () => {
    const { t, admin } = await world();
    expectValidationError(await put(t.id, admin.headers, {}), "routingStrategy");
    expectValidationError(
      await put(t.id, admin.headers, { routingStrategy: "Round Robin" }),
      "routingStrategy",
    );
    const extra = await put(t.id, admin.headers, { routingStrategy: "manual", calendarId: "x" });
    expect(extra.statusCode).toBe(400);
  });

  it("S5 404 · notfound — another organisation's team and a missing one; nothing written", async () => {
    const { admin } = await world();
    const theirs = await team((await organization()).id);
    for (const id of [theirs.id, "cm_missing"]) {
      expectError(
        await put(id, admin.headers, { routingStrategy: "round_robin" }),
        404,
        "NOT_FOUND",
      );
    }
    expect(await prisma.helpdeskDepartmentSettings.count()).toBe(0);
  });

  it("S6 401 · unauth — no session, whatever the body", async () => {
    const res = await app.inject({ method: "PUT", url: url("x"), payload: { nope: 1 } });
    expectError(res, 401, "UNAUTHORIZED");
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("S7 403 · forbidden — departments:manage alone does not configure the helpdesk", async () => {
    const a = await organization();
    const t = await team(a.id);
    const manager = await operator(app, a, ["departments:manage"]);
    expectError(
      await put(t.id, manager.headers, { routingStrategy: "round_robin" }),
      403,
      "FORBIDDEN",
    );
    expect(await prisma.helpdeskDepartmentSettings.count()).toBe(0);
  });

  // #183 D5: the team's live-chat settings, beside its strategy.
  const HOURS = { timeZone: "Asia/Tehran", weekly: { sat: [[540, 1080]] } };

  it("S8 200 · round-trip — office hours, queue limit and chats per operator; absent keeps, null clears; audited by name", async () => {
    const { a, t, admin } = await world();
    const res = await put(t.id, admin.headers, {
      routingStrategy: "least_loaded",
      officeHours: HOURS,
      maxQueueLength: 5,
      maxConcurrentChats: 2,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().settings).toMatchObject({
      officeHours: HOURS,
      maxQueueLength: 5,
      maxConcurrentChats: 2,
    });
    await expectPersisted(
      "helpdeskDepartmentSettings",
      { organizationId: a.id, departmentId: t.id },
      { maxQueueLength: 5, maxConcurrentChats: 2 },
    );
    // Absent: kept.
    const kept = await put(t.id, admin.headers, { routingStrategy: "least_loaded" });
    expect(kept.json().settings).toMatchObject({ officeHours: HOURS, maxQueueLength: 5 });
    expect(await auditOf("helpdesk.department_settings.updated")).toHaveLength(1);
    // Null: cleared; a higher chat limit routes what waits.
    add.mockClear();
    const cleared = await put(t.id, admin.headers, {
      routingStrategy: "least_loaded",
      officeHours: null,
      maxQueueLength: null,
      maxConcurrentChats: 3,
    });
    expect(cleared.json().settings).toMatchObject({
      officeHours: null,
      maxQueueLength: null,
      maxConcurrentChats: 3,
    });
    const back = await app.inject({ method: "GET", url: url(t.id), headers: admin.headers });
    expect(back.json().settings).toEqual(cleared.json().settings);
    const entries = await auditOf("helpdesk.department_settings.updated");
    expect(entries).toHaveLength(2);
    expect(entries[1]!.metadata).toMatchObject({
      chatSettings: ["officeHours", "maxQueueLength", "maxConcurrentChats"],
    });
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      { organizationId: a.id, departmentId: t.id },
      expect.anything(),
    );
  });

  it("S9 422 · validation — office hours the calendar cannot read, on officeHours; nothing written", async () => {
    const { t, admin } = await world();
    for (const officeHours of [
      { timeZone: "Mars/Olympus", weekly: {} },
      { timeZone: "Asia/Tehran", weekly: { sat: [[600, 540]] } },
      {
        timeZone: "Asia/Tehran",
        weekly: {
          sat: [
            [540, 700],
            [600, 800],
          ],
        },
      },
    ]) {
      const res = await put(t.id, admin.headers, { routingStrategy: "manual", officeHours });
      expect(expectFieldValidationError(res, "officeHours").key).toBe(
        "helpdesk.office_hours_invalid",
      );
    }
    expect(await prisma.helpdeskDepartmentSettings.count()).toBe(0);
  });

  it("S10 400 · validation — a queue limit or a chat limit out of range, a malformed calendar", async () => {
    const { t, admin } = await world();
    for (const extra of [
      { maxQueueLength: -1 },
      { maxConcurrentChats: 0 },
      { maxConcurrentChats: 101 },
      { officeHours: { weekly: {} } },
      { officeHours: { timeZone: "Asia/Tehran", weekly: { someday: [] } } },
    ]) {
      const res = await put(t.id, admin.headers, { routingStrategy: "manual", ...extra });
      expect(res.statusCode).toBe(400);
    }
    expect(await prisma.helpdeskDepartmentSettings.count()).toBe(0);
  });
});
