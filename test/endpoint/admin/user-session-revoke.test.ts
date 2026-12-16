import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Forced sign-out (M34 T34.2b).
 *
 * The customer's own half shipped in M20; what is new is the operator's, the
 * notification, and the property the review flagged as untested and wrong:
 * revoking a session must revoke its whole rotation CHAIN.
 *
 * That last one is the sharp test in this file, and it is written as the race
 * it actually is — the listing happens, the customer's browser rotates, the
 * click lands on a row that rotation already revoked. Killing only that row
 * leaves a live descendant and tells the operator the session is dead.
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
const { asUser, asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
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

/** Can this refresh token still buy a session? The only honest test of "revoked". */
const refreshWorks = async (refreshToken: string) =>
  (
    await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refreshToken}` },
    })
  ).statusCode === 200;

describe("DELETE /admin/users/{id}/sessions/{sessionId} — an operator ending somebody's session (M34 T34.2b)", () => {
  it("ends it, names the subject, and tells the customer", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app, { firstName: "Roya" });
    const pair = await issueTokenPair(app, customer.id, {});
    const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId: customer.id } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/users/${customer.id}/sessions/${row.id}`,
      headers: { cookie: admin.cookie },
    });
    const body = res.json() as { user: { id: string }; revoked: number };

    expect(res.statusCode).toBe(200);
    expect(body.user.id).toBe(customer.id);
    expect(await refreshWorks(pair.refreshToken)).toBe(false);
    // Being signed out by somebody else looks exactly like a compromise from
    // the inside; an unexplained sign-out is how a support action becomes a
    // support ticket.
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "account.session_revoked",
      expect.objectContaining({ firstName: "Roya" }),
      expect.objectContaining({ user: customer.email }),
    );
  });

  it("audits it against the operator", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    await issueTokenPair(app, customer.id, {});
    const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId: customer.id } });

    await app.inject({
      method: "DELETE",
      url: `/admin/users/${customer.id}/sessions/${row.id}`,
      headers: { cookie: admin.cookie },
    });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "user.session_revoke" },
    });
    expect(entry.actorId).toBe(admin.id);
    expect(entry.targetId).toBe(customer.id);
  });

  it("404s a session belonging to somebody else — not 403", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    const stranger = await asUser(app);
    await issueTokenPair(app, stranger.id, {});
    const theirs = await prisma.refreshToken.findFirstOrThrow({ where: { userId: stranger.id } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/users/${customer.id}/sessions/${theirs.id}`,
      headers: { cookie: admin.cookie },
    });
    // A 403 would confirm the id exists somewhere. A revocation surface is a
    // poor place to build an oracle.
    expect(res.statusCode).toBe(404);
    // And the stranger's session is untouched — the refusal did not half-act.
    const untouched = await prisma.refreshToken.findFirstOrThrow({ where: { id: theirs.id } });
    expect(untouched.revokedAt).toBeNull();
  });

  it("is closed to an admin who may not edit users, and to a guest", async () => {
    const customer = await asUser(app);
    await issueTokenPair(app, customer.id, {});
    const row = await prisma.refreshToken.findFirstOrThrow({ where: { userId: customer.id } });

    const weak = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: `r_${unique()}`,
        name: "Reader",
        level: 40,
        capabilities: { create: [{ capability: "content:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: weak.id, roleId: role.id } });
    await invalidateUser(weak.id);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/users/${customer.id}/sessions/${row.id}`,
          headers: { cookie: weak.cookie },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/users/${customer.id}/sessions/${row.id}`,
        })
      ).statusCode,
    ).toBe(401);
  });

  it("ends every session at once, and says how many", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    const a = await issueTokenPair(app, customer.id, {});
    const b = await issueTokenPair(app, customer.id, {});

    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${customer.id}/sessions/revoke-all`,
      headers: { cookie: admin.cookie },
    });
    const body = res.json() as { revoked: number };

    expect(res.statusCode).toBe(200);
    expect(body.revoked).toBe(2);
    expect(await refreshWorks(a.refreshToken)).toBe(false);
    expect(await refreshWorks(b.refreshToken)).toBe(false);
  });

  it("404s an account that does not exist", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/users/usr_nobody/sessions/revoke-all",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /admin/users/{id}/sessions/revoke-all — revoking follows the CHAIN (M34 T34.2b AC5)", () => {
  it("kills a descendant the customer rotated into after the listing", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    const pair = await issueTokenPair(app, customer.id, {});

    // The operator's screen: this is the row they can see and will click.
    const listed = await prisma.refreshToken.findFirstOrThrow({ where: { userId: customer.id } });

    // Between the listing and the click, the customer's browser refreshes.
    // Rotation revokes `listed` and issues a live descendant.
    const rotated = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${pair.refreshToken}` },
    });
    expect(rotated.statusCode).toBe(200);
    const descendant = cookieValue(rotated, "refresh_token")!;
    // Checked in the DATABASE, not by refreshing: presenting a refresh token
    // ROTATES it, so "prove it works" would consume the very thing the rest of
    // this test is about and the assertion below would pass for the wrong
    // reason. (It did, until a probe showed the test agreed with the bug.)
    const live = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: customer.id, revokedAt: null },
    });
    expect(live.id).not.toBe(listed.id);

    // The click lands on the row that rotation already revoked.
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/users/${customer.id}/sessions/${listed.id}`,
      headers: { cookie: admin.cookie },
    });
    // Not a 404: rotation revoking it a moment ago is not "no such session",
    // and turning the race into a confusing error would be a worse fix.
    expect(res.statusCode).toBe(200);

    // The property. Killing only the named row would leave this alive, and the
    // operator would have been told the session was dead.
    const stillAlive = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${descendant}` },
    });
    expect(stillAlive.statusCode).toBe(401);
  });

  it("follows a chain several rotations long", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    const pair = await issueTokenPair(app, customer.id, {});
    const head = await prisma.refreshToken.findFirstOrThrow({ where: { userId: customer.id } });

    let token = pair.refreshToken;
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${token}` },
      });
      expect(res.statusCode).toBe(200);
      token = cookieValue(res, "refresh_token")!;
    }

    await app.inject({
      method: "DELETE",
      url: `/admin/users/${customer.id}/sessions/${head.id}`,
      headers: { cookie: admin.cookie },
    });

    expect(await refreshWorks(token)).toBe(false);
    // And nothing in the chain survived.
    const live = await prisma.refreshToken.count({
      where: { userId: customer.id, revokedAt: null },
    });
    expect(live).toBe(0);
  });

  it("does the same on the CUSTOMER's own endpoint — one implementation, not two", async () => {
    const customer = await asUser(app);
    const pair = await issueTokenPair(app, customer.id, {});
    const head = await prisma.refreshToken.findFirstOrThrow({ where: { userId: customer.id } });

    const rotated = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${pair.refreshToken}` },
    });
    const descendant = cookieValue(rotated, "refresh_token")!;

    const res = await app.inject({
      method: "DELETE",
      url: `/me/security/sessions/${head.id}`,
      headers: { cookie: `access_token=${cookieValue(rotated, "access_token")!}` },
    });
    expect(res.statusCode).toBe(200);
    expect(await refreshWorks(descendant)).toBe(false);
  });
});
