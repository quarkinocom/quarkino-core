import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The session directory (M34 T34.2a).
 *
 * Most of this shipped in M20 — the customer's own listing, its pagination and
 * its current-session marker — which the 2026-08-26 review established before a
 * line was written. What is new is the OPERATOR's view, the support visit that
 * appears in both, and the one property M20 left true-by-construction and
 * untested: a rotated refresh chain is ONE session, not one per rotation.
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
const { asUser, asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");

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

interface Session {
  id: string;
  kind: "device" | "support";
  current: boolean;
  supportOperator: { id: string; displayName: string } | null;
  expiresAt: string | null;
}
interface Listing {
  sessions: Session[];
  total: number;
  page: number;
  pageSize: number;
  user?: { id: string; displayName: string };
}

async function operator() {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `op_${unique()}`,
      name: "Operator",
      level: 80,
      capabilities: {
        create: [{ capability: "impersonation:manage" }, { capability: "users:manage" }],
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  await invalidateUser(actor.id);
  const pair = await issueTokenPair(app, actor.id, {});
  const stepUp = await mintStepUpToken(app, actor.id);
  return {
    id: actor.id,
    startCookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}; step_up=${stepUp.token}`,
    ownCookie: `access_token=${pair.accessToken}`,
  };
}

const mine = async (cookie: string, query = "") =>
  (
    await app.inject({
      method: "GET",
      url: `/me/security/sessions${query}`,
      headers: { cookie },
    })
  ).json() as Listing;

describe("GET /admin/users/{id}/sessions — the operator's view of somebody's sessions (M34 T34.2a)", () => {
  it("lists them, and names the subject as an actor rather than an id", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app, { firstName: "Dara", lastName: "Nouri" });
    await issueTokenPair(app, customer.id, { ipAddress: "10.0.0.9", userAgent: "Firefox" });

    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
      headers: { cookie: admin.cookie },
    });
    const body = res.json() as Listing;

    expect(res.statusCode).toBe(200);
    expect(body.user?.id).toBe(customer.id);
    expect(body.user?.displayName).toBe("Dara Nouri");
    expect(body.sessions).toHaveLength(1);
    // A surface about a person must not hand back token material.
    expect(res.body).not.toContain("tokenHash");
  });

  it("audits the read — knowing where somebody is signed in should leave a trace", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);

    await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
      headers: { cookie: admin.cookie },
    });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "user.sessions_read" },
    });
    expect(entry.actorId).toBe(admin.id);
    expect(entry.targetId).toBe(customer.id);
  });

  it("is closed to an admin who may not view users, and to a guest", async () => {
    const customer = await asUser(app);
    const weak = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: `r_${unique()}`,
        name: "Editor-ish",
        level: 40,
        capabilities: { create: [{ capability: "content:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: weak.id, roleId: role.id } });
    await invalidateUser(weak.id);

    const denied = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
      headers: { cookie: weak.cookie },
    });
    expect(denied.statusCode).toBe(403);

    const guest = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
    });
    expect(guest.statusCode).toBe(401);
  });

  it("404s an account that does not exist", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/users/usr_nobody/sessions",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("a rotated chain is ONE session (M34 T34.2a AC2)", () => {
  it("stays at one after a refresh, rather than growing a row per rotation", async () => {
    const customer = await asUser(app);
    const pair = await issueTokenPair(app, customer.id, {});
    const cookie = `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}`;

    expect((await mine(cookie)).total).toBe(1);

    // Rotate. The property holds by construction — rotation revokes the row it
    // replaces and the query filters `revokedAt: null` — and "by construction"
    // is exactly the claim this repo has learned to pin rather than trust.
    const refreshed = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie },
    });
    expect(refreshed.statusCode).toBe(200);
    const rotated = `access_token=${cookieValue(refreshed, "access_token")!}; refresh_token=${cookieValue(refreshed, "refresh_token")!}`;

    const after = await mine(rotated);
    expect(after.total).toBe(1);
    expect(after.sessions).toHaveLength(1);
    // And it is the caller's own, still marked.
    expect(after.sessions[0]!.current).toBe(true);
  });
});

describe("a support visit is visible to both sides (M34 T34.2a AC1b)", () => {
  async function visiting() {
    const op = await operator();
    const customer = await asUser(app);
    const own = await issueTokenPair(app, customer.id, { userAgent: "Safari" });
    const started = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/impersonate`,
      headers: { cookie: op.startCookie },
    });
    expect(started.statusCode).toBe(200);
    return {
      op,
      customer,
      customerCookie: `access_token=${own.accessToken}; refresh_token=${own.refreshToken}`,
    };
  }

  it("appears in the CUSTOMER's own directory, labelled and attributed", async () => {
    const { op, customerCookie } = await visiting();

    const body = await mine(customerCookie);
    const support = body.sessions.find((s) => s.kind === "support");

    // Hiding it is what most products do; the owner chose otherwise, and the
    // directory is the first place a worried customer looks.
    expect(support).toBeDefined();
    expect(support!.supportOperator?.id).toBe(op.id);
    expect(support!.expiresAt).not.toBeNull();
    // The device session is still there beside it, and still says what it is.
    expect(body.sessions.some((s) => s.kind === "device")).toBe(true);
    expect(body.total).toBe(2);
  });

  it("appears in the OPERATOR's view too, so a colleague sees somebody is already in", async () => {
    const { op, customer } = await visiting();
    const admin = await asAdmin(app, ["users:manage"]);

    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/sessions`,
      headers: { cookie: admin.cookie },
    });
    const body = res.json() as Listing;
    expect(body.sessions.some((s) => s.kind === "support")).toBe(true);
    expect(body.sessions.find((s) => s.kind === "support")!.supportOperator?.id).toBe(op.id);
  });

  it("disappears the moment the visit is stopped", async () => {
    const { op, customer, customerCookie } = await visiting();
    expect((await mine(customerCookie)).sessions.some((s) => s.kind === "support")).toBe(true);

    const { stopImpersonations } =
      await import("../../../src/services/auth/impersonation.service.js");
    await stopImpersonations(op.id);

    // A visit the operator ended is not one the customer should still be warned
    // about — the listing asks the same live question every request asks.
    const after = await mine(customerCookie);
    expect(after.sessions.some((s) => s.kind === "support")).toBe(false);
    expect(after.total).toBe(1);
    expect(customer.id).toBeTruthy();
  });

  it("says `kind` on an ordinary session too — absence must never mean 'no'", async () => {
    const customer = await asUser(app);
    const pair = await issueTokenPair(app, customer.id, {});
    const body = await mine(`access_token=${pair.accessToken}`);

    expect(body.sessions).not.toHaveLength(0);
    for (const session of body.sessions) {
      expect(session.kind).toBe("device");
      expect(session.supportOperator).toBeNull();
    }
  });
});
