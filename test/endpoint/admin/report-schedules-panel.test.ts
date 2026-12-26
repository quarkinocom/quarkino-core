import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");

/**
 * The report schedules, as the admin panel reads them (#134).
 *   GET /admin/report-schedules/      → docs/endpoints/scenarios/admin-report-schedules/GET_admin_report_schedules.md
 *   GET /admin/report-schedules/{id}  → …/GET_admin_report_schedules_id.md
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const URL = "/admin/report-schedules/";

async function setup() {
  const operator = await asAdminWithCapability(app, ["orders:manage"]);
  const res = await app.inject({
    method: "POST",
    url: URL,
    headers: { cookie: operator.cookie },
    payload: {
      name: "Best sellers, daily",
      reportKey: "commerce.best_sellers",
      cadence: "DAILY",
      recipientIds: [operator.id],
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { operator, id: res.json().schedule.id as string };
}

async function run(
  scheduleId: string,
  minutesAgo: number,
  over: { status: string; reason?: string; delivered?: number; refused?: number },
) {
  const finishedAt = new Date(Date.now() - minutesAgo * 60_000);
  await prisma.reportScheduleRun.create({
    data: {
      scheduleId,
      dueAt: finishedAt,
      status: over.status,
      reason: over.reason ?? null,
      delivered: over.delivered ?? 0,
      refused: over.refused ?? 0,
      finishedAt: over.status === "PENDING" ? null : finishedAt,
    },
  });
}

describe("GET /admin/report-schedules/{id} — #134: how the last run went", () => {
  it("🔴 #134: a schedule that has never fired says so, with lastRun null", async () => {
    const { operator, id } = await setup();
    const res = await app.inject({
      method: "GET",
      url: `${URL}${id}`,
      headers: { cookie: operator.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().schedule.lastRun).toBeNull();
  });

  it("🔴 #134: the newest finished run is the last run: time, outcome, error key and reason", async () => {
    const { operator, id } = await setup();
    await run(id, 180, { status: "SENT", delivered: 1 });
    await run(id, 60, { status: "FAILED", reason: "the export could not be built" });
    await run(id, 1, { status: "PENDING" }); // in flight: not an outcome yet
    const res = await app.inject({
      method: "GET",
      url: `${URL}${id}`,
      headers: { cookie: operator.cookie },
    });
    const last = res.json().schedule.lastRun;
    expect(last).toMatchObject({
      status: "FAILED",
      errorKey: "report_schedule.run_failed",
      reason: "the export could not be built",
      reasonKey: "transfer.schedule.reason.other",
      reasonParams: { detail: "the export could not be built" },
      delivered: 0,
      refused: 0,
    });
    expect(Math.abs(Date.parse(last.finishedAt) - (Date.now() - 60 * 60_000))).toBeLessThan(5000);
  });

  it("#134: a delivered run has no error key, and the list carries the same object per schedule", async () => {
    const { operator, id } = await setup();
    await run(id, 5, { status: "SENT", delivered: 1 });
    const list = await app.inject({
      method: "GET",
      url: URL,
      headers: { cookie: operator.cookie },
    });
    const row = list.json().schedules.find((s: { id: string }) => s.id === id);
    expect(row.lastRun).toMatchObject({ status: "SENT", errorKey: null, delivered: 1 });
  });
});

describe("PUT /admin/report-schedules/{id} — #349: an edit does not take the alert away", () => {
  const RULE = {
    metric: "windowNetMinor",
    comparison: "previous_period",
    band: { belowPercent: 20 },
    reAlert: "once_until_recovered",
  };
  const base = {
    name: "Revenue, daily",
    reportKey: "commerce.revenue_over_time",
    cadence: "DAILY",
  };

  async function watched() {
    const operator = await asAdminWithCapability(app, ["orders:manage"]);
    const send = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: { cookie: operator.cookie },
        ...(payload ? { payload: { ...base, recipientIds: [operator.id], ...payload } } : {}),
      });
    const made = await send("POST", URL, { anomalyRule: RULE });
    expect(made.statusCode, made.body).toBe(201);
    const { id, anomalyRule } = made.json().schedule;
    expect(anomalyRule).toEqual(RULE);
    return { id: id as string, send };
  }
  const stored = async (id: string) =>
    (await prisma.reportSchedule.findUniqueOrThrow({ where: { id } })).anomalyRule;

  it("🔴 the rule is answered by every read, and stays when a client that left it out saves", async () => {
    const { id, send } = await watched();
    expect((await send("GET", `${URL}${id}`)).json().schedule.anomalyRule).toEqual(RULE);
    expect((await send("GET", URL)).json().schedules[0].anomalyRule).toEqual(RULE);

    const renamed = await send("PUT", `${URL}${id}`, { name: "Renamed" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json().schedule).toMatchObject({ name: "Renamed", anomalyRule: RULE });
    expect(await stored(id)).toEqual(RULE);
  });

  it("null removes it", async () => {
    const { id, send } = await watched();
    const res = await send("PUT", `${URL}${id}`, { anomalyRule: null });
    expect(res.json().schedule.anomalyRule).toBeNull();
    expect(await stored(id)).toBeNull();
  });
});
