import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const purge = vi.hoisted(() => ({ failure: null as Error | null }));
vi.mock("../../../src/services/retention/registry.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/services/retention/registry.js")>();
  return {
    ...real,
    runAllPurgeJobs: (...args: Parameters<typeof real.runAllPurgeJobs>) =>
      purge.failure ? Promise.reject(purge.failure) : real.runAllPurgeJobs(...args),
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { locks } = await import("../../../src/services/limits/lock.js");
const { processSecurityRetention } =
  await import("../../../src/lib/queue/workers/security-retention.worker.js");

/**
 * POST /admin/retention/purge — #134: "purge now", the scheduled purge on demand.
 *   → docs/endpoints/scenarios/admin-retention/POST_admin_retention_purge.md
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  purge.failure = null;
});

const overdue = () =>
  prisma.loginAttempt.create({
    data: {
      email: "long-ago@example.com",
      success: false,
      method: "password",
      context: "customer",
      createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
    },
  });
const attempts = () => prisma.loginAttempt.count({ where: { email: "long-ago@example.com" } });

async function stepped(actor: { id: string; cookie: string }) {
  return { cookie: actor.cookie, "x-step-up-token": (await mintStepUpToken(app, actor.id)).token };
}
const post = (headers?: Record<string, string>) =>
  app.inject({ method: "POST", url: "/admin/retention/purge", ...(headers ? { headers } : {}) });

describe("POST /admin/retention/purge — #134: purge now, the scheduled sweep on demand", () => {
  it("🔴 #134: a fresh step-up runs every registered purge, and the audit trail names who", async () => {
    const admin = await asAdmin(app);
    await overdue();
    const res = await post(await stepped(admin));
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(await attempts()).toBe(0);
    expect(body.totalDeleted).toBeGreaterThanOrEqual(1);
    expect(body.rows.find((r: { model: string }) => r.model === "LoginAttempt")).toMatchObject({
      deleted: 1,
    });
    const row = await prisma.auditLog.findFirst({ where: { action: "retention.purge_now" } });
    expect(row?.actorId).toBe(admin.id);
    expect(row?.metadata).toMatchObject({ totalDeleted: body.totalDeleted });
  });

  it("🔴 a run that fails part way still says who asked for it", async () => {
    const admin = await asAdmin(app);
    const headers = await stepped(admin);
    purge.failure = new Error("the third job failed");
    expect((await post(headers)).statusCode).toBe(500);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: "retention.purge_now" },
    });
    expect(row).toMatchObject({ actorId: admin.id, metadata: { failed: true } });
  });

  it("#134: it takes what the scheduled sweep takes, no more", async () => {
    const admin = await asAdmin(app);
    await overdue();
    await prisma.loginAttempt.create({
      data: { email: "fresh@example.com", success: false, method: "password", context: "customer" },
    });
    await post(await stepped(admin));
    expect(await prisma.loginAttempt.count({ where: { email: "fresh@example.com" } })).toBe(1);
    await overdue();
    await processSecurityRetention({} as never);
    expect(await attempts()).toBe(0);
  });

  it("🔴 #134: without a fresh step-up it answers 403 STEP_UP_REQUIRED and deletes nothing", async () => {
    const admin = await asAdmin(app);
    await overdue();
    const res = await post({ cookie: admin.cookie });
    expectError(res, 403, "STEP_UP_REQUIRED");
    expect(await attempts()).toBe(1);
  });

  it("#134: guests 401, customers 403, an operator without settings:manage 403", async () => {
    await overdue();
    expect((await post()).statusCode).toBe(401);
    const user = await asUser(app);
    expect((await post(await stepped(user))).statusCode).toBe(403);
    const operator = await asAdminWithout(app, "settings:manage");
    expectError(await post(await stepped(operator)), 403);
    expect(await attempts()).toBe(1);
  });

  it("🔴 #134: a purge already running answers 409 retention.purge_running and deletes nothing", async () => {
    const admin = await asAdmin(app);
    await overdue();
    const held = await locks.acquire("retention:purge", { ttlMs: 60_000 });
    try {
      const res = await post(await stepped(admin));
      expect(expectError(res, 409, "CONFLICT").key).toBe("retention.purge_running");
      expect(await attempts()).toBe(1);
    } finally {
      await held?.release();
    }
    expect((await post(await stepped(admin))).statusCode).toBe(200);
  });

  it("#134: the scheduled sweep stands aside while a purge-now holds the lock", async () => {
    await overdue();
    const held = await locks.acquire("retention:purge", { ttlMs: 60_000 });
    try {
      await processSecurityRetention({} as never);
      expect(await attempts()).toBe(1);
    } finally {
      await held?.release();
    }
  });

  it("🔴 #356: settings:manage for every organisation purges from inside a company, as it writes the instance's other rows", async () => {
    const organization = await prisma.organization.create({
      data: { key: "wide", name: "Wide" },
    });
    const operator = await asOperatorIn(app, organization, ["settings:manage@all_orgs"]);
    const purge = (headers: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/admin/retention/purge",
        headers: { ...operator.headers, ...headers },
      });
    expect(expectError(await purge({}), 403).code).toBe("STEP_UP_REQUIRED");
    const res = await purge({ "x-step-up-token": (await mintStepUpToken(app, operator.id)).token });
    expect(res.statusCode, res.body).toBe(200);
  });

  it("#356: a company's own operator is refused before any step-up is asked for", async () => {
    const organization = await prisma.organization.create({
      data: { key: "narrow", name: "Narrow" },
    });
    const operator = await asOperatorIn(app, organization, ["settings:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/retention/purge",
      headers: operator.headers,
    });
    expect(expectError(res, 403).key).toBe("retention.purge_is_the_instances");
  });

  it("#134: a company's own operator is refused: a purge is the instance's", async () => {
    const organization = await prisma.organization.create({
      data: { key: `org${Math.random().toString(36).slice(2, 10)}`, name: "Tenant" },
    });
    const operator = await asOperatorIn(app, organization, ["settings:manage"]);
    await overdue();
    const res = await post({
      ...operator.headers,
      "x-step-up-token": (await mintStepUpToken(app, operator.id)).token,
    });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("retention.purge_is_the_instances");
    expect(await attempts()).toBe(1);
  });
});
