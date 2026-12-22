import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-295 — a support session cannot be started on a disabled account.
 *   POST /admin/users/{id}/impersonate → docs/endpoints/scenarios/admin-users/POST_admin_users_id_impersonate.md
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asBareAdmin, giveSystemRole } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { ERROR_CODES } = await import("../../../src/i18n/error-codes.js");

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

/** Read a Set-Cookie value back off a reply. */
function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | null {
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const line of all) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(line);
    if (match) return match[1]!;
  }
  return null;
}

/**
 * An operator who may impersonate, with a real refresh token and a fresh
 * step-up — the state a panel is actually in when it starts one.
 */
async function operator(options: { capability?: string; level?: number } = {}) {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: options.level ?? 80,
      capabilities: {
        create: [{ capability: options.capability ?? "impersonation:manage" }],
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);

  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    /** Everything a real operator's browser holds. */
    cookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
    /** The same, with the step-up gone stale. */
    cookieWithoutStepUp: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}`,
    refreshToken: pair.refreshToken,
  };
}

const start = (cookie: string, subjectId: string) =>
  app.inject({
    method: "POST",
    url: `/admin/users/${subjectId}/impersonate`,
    headers: { cookie },
  });

describe("POST /admin/users/{id}/impersonate — F-295: a disabled account", () => {
  it("🔴 F-295: is refused with 409, and no visit is opened", async () => {
    const actor = await operator();
    const customer = await asUser(app);
    await prisma.user.update({ where: { id: customer.id }, data: { status: "DISABLED" } });

    const res = await start(actor.cookie, customer.id);
    expectError(res, 409);
    expect(res.json().error.key).toBe("impersonation.subject_disabled");
    expect(res.headers["set-cookie"] ?? "").not.toContain("access_token=ey");
    expect(await prisma.auditLog.count({ where: { action: "impersonation.start" } })).toBe(0);
  });

  it("F-295: an active account is still entered", async () => {
    const actor = await operator();
    const customer = await asUser(app);
    const res = await start(actor.cookie, customer.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "impersonation.start" } })).toBe(1);
  });
});
