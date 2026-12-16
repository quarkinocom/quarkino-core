import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Attribution, telling the customer, and dying on time (M34 T34.1d).
 *
 * An impersonation that leaves no trace is indistinguishable from a compromise,
 * so the three claims here are about what SURVIVES the session rather than what
 * it can do.
 *
 * The termination cases are the sharp ones. Each is written so the session is
 * ended by something that never touched the impersonation token — the operator
 * logging out of their own session, their right being revoked, their right
 * lapsing — because "it stops when you press stop" is the easy half.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");
const { IMPERSONATION_NOTIFY_KEY } =
  await import("../../../src/services/settings/security-settings.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | null {
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const line of all) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(line);
    if (match) return match[1]!;
  }
  return null;
}

/** An operator holding the right, with the cookies a real panel would have. */
async function operator() {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: 80,
      capabilities: { create: [{ capability: "impersonation:manage" }] },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);

  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    roleId: role.id,
    ownCookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}`,
    startCookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
  };
}

/** Start a visit and hand back the support cookie. */
async function visit() {
  const op = await operator();
  const customer = await asUser(app, { firstName: "Leila" });
  const res = await app.inject({
    method: "POST",
    url: `/admin/users/${customer.id}/impersonate`,
    headers: { cookie: op.startCookie },
  });
  expect(res.statusCode).toBe(200);
  return { op, customer, support: `access_token=${cookieValue(res, "access_token")!}` };
}

const stillWorks = async (cookie: string) =>
  (await app.inject({ method: "GET", url: "/auth/me", headers: { cookie } })).statusCode;

describe("every act carries both identities (M34 T34.1d)", () => {
  it("attributes a row written by a service that knows nothing about impersonation", async () => {
    const { recordAudit } = await import("../../../src/services/audit/audit.service.js");
    const { withRequestContext } = await import("../../../src/lib/request-context.js");
    const customer = await asUser(app);
    const op = await operator();

    // The seam, exercised the way the seventeen audit-writing modules use it:
    // an ordinary `recordAudit` call with no idea a support session exists.
    await withRequestContext({ impersonatorId: op.id }, async () => {
      await recordAudit({
        actorId: customer.id,
        action: "ugc.created",
        targetType: "ugc_post",
        targetId: "post_1",
      });
    });

    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "ugc.created" } });
    // `actorId` stays the person the request resolved as, so the customer's own
    // history reads correctly; the impersonator says who is ANSWERABLE.
    expect(row.actorId).toBe(customer.id);
    expect(row.impersonatorId).toBe(op.id);
  });

  it("leaves the column NULL for a genuine act by the same person", async () => {
    const { recordAudit } = await import("../../../src/services/audit/audit.service.js");
    const customer = await asUser(app);

    await recordAudit({
      actorId: customer.id,
      action: "ugc.created",
      targetType: "ugc_post",
      targetId: "post_1",
    });

    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "ugc.created" } });
    // The null IS the flag: a support act is distinguishable from the
    // customer's own without parsing anything.
    expect(row.impersonatorId).toBeNull();
  });

  it("bounds the visit with two rows that read from the right side", async () => {
    const { op, customer, support } = await visit();
    await app.inject({
      method: "POST",
      url: "/auth/impersonate/stop",
      headers: { cookie: `${support}; refresh_token=${op.ownCookie.split("refresh_token=")[1]!}` },
    });

    const start = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.start" },
    });
    const stop = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.stop" },
    });

    // START is the operator's own act — made from their own session, before
    // any impersonation existed. Marking it impersonated would say the support
    // session started itself.
    expect(start.actorId).toBe(op.id);
    expect(start.impersonatorId).toBeNull();
    expect(start.targetId).toBe(customer.id);

    // STOP is made from INSIDE the visit, so it reads like everything else that
    // happened there: the customer's request, the operator answerable.
    expect(stop.actorId).toBe(customer.id);
    expect(stop.impersonatorId).toBe(op.id);
  });

  it("writes no impersonator outside a request at all", async () => {
    const { recordAudit } = await import("../../../src/services/audit/audit.service.js");
    const customer = await asUser(app);
    await recordAudit({
      actorId: customer.id,
      action: "user.update",
      targetType: "user",
      targetId: customer.id,
    });

    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.update" } });
    // A worker or a seed is nobody acting as anybody.
    expect(row.impersonatorId).toBeNull();
  });
});

describe("the customer is told, or the decision is recorded (M34 T34.1d)", () => {
  it("notifies them in the default configuration", async () => {
    const { customer } = await visit();

    expect(notifyMock.notify).toHaveBeenCalledWith(
      "account.support_access",
      expect.objectContaining({ firstName: "Leila" }),
      expect.objectContaining({ user: customer.email }),
    );
    const start = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.start" },
    });
    expect(start.metadata).toMatchObject({ customerNotified: true });
  });

  it("stays silent when the instance turned it off — and says so on the row", async () => {
    await prisma.setting.create({
      data: {
        key: IMPERSONATION_NOTIFY_KEY,
        group: "security",
        label: "Notify on support access",
        type: "BOOLEAN",
        value: false,
      },
    });

    await visit();

    expect(notifyMock.notify).not.toHaveBeenCalledWith(
      "account.support_access",
      expect.anything(),
      expect.anything(),
    );
    const start = await prisma.auditLog.findFirstOrThrow({
      where: { action: "impersonation.start" },
    });
    // "The customer was not told" is a fact with a reason attached, not a
    // silence.
    expect(start.metadata).toMatchObject({ customerNotified: false });
  });
});

describe("it dies without anybody pressing stop (M34 T34.1d)", () => {
  it("ends when the OPERATOR logs out of their own session", async () => {
    const { op, support } = await visit();
    expect(await stillWorks(support)).toBe(200);

    // Nothing here touches the impersonation token: the operator is signing out
    // of their own session, in another tab, and would never think to stop first.
    const out = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: op.ownCookie },
    });
    expect(out.statusCode).toBe(200);

    expect(await stillWorks(support)).toBe(401);
  });

  it("ends when the operator's right is REVOKED mid-session", async () => {
    const { op, support } = await visit();
    expect(await stillWorks(support)).toBe(200);

    // The M33 T33.1b rule applied to a session rather than a route: the answer
    // comes from rows, so it lands on the very next request.
    await prisma.roleCapability.deleteMany({
      where: { roleId: op.roleId, capability: "impersonation:manage" },
    });
    await invalidateUser(op.id);

    expect(await stillWorks(support)).toBe(401);
  });

  it("ends when the operator's right EXPIRES mid-session (#150)", async () => {
    const { op, support } = await visit();
    expect(await stillWorks(support)).toBe(200);

    // The second door. Since time-bounded grants there are two ways to lose a
    // right, and a session that survived one of them would be a hole with a
    // date on it.
    await prisma.roleAssignment.update({
      where: { userId_roleId: { userId: op.id, roleId: op.roleId } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await invalidateUser(op.id);

    expect(await stillWorks(support)).toBe(401);
  });

  it("leaves the operator's OWN session working after their right is revoked", async () => {
    const { op, support } = await visit();
    await prisma.roleCapability.deleteMany({
      where: { roleId: op.roleId, capability: "impersonation:manage" },
    });
    await invalidateUser(op.id);

    expect(await stillWorks(support)).toBe(401);
    // Losing the right to impersonate is not losing your account. A guard that
    // took both would be a support desk locked out of the panel.
    expect(await stillWorks(op.ownCookie)).toBe(200);
  });
});
