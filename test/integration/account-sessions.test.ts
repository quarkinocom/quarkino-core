import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");

// T20.8 — self-service login history + session list/revoke (all self-scoped).

interface Session {
  id: string;
  current: boolean;
  ipAddress: string | null;
}

describe("M20 T20.8 — login history + sessions", () => {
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

  const PASSWORD = "correct horse battery staple";
  let ipCounter = 0;
  const ip = () => `203.0.114.${(ipCounter += 1)}`;

  async function makeAdmin(email: string) {
    const __u = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    await giveSystemRole(__u.id, "super_admin");
    return __u;
  }

  /** Log in and return the access + refresh cookies for that new session. */
  async function login(email: string) {
    const address = ip();
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-forwarded-for": address },
      remoteAddress: address,
      payload: { email, password: PASSWORD },
    });
    const access = res.cookies.find((c) => c.name === "access_token")!.value;
    const refresh = res.cookies.find((c) => c.name === "refresh_token")!.value;
    return { cookie: `access_token=${access}; refresh_token=${refresh}`, address };
  }

  it("lists active sessions and flags the current one", async () => {
    const admin = await makeAdmin("multi@x.com");
    await login("multi@x.com");
    await login("multi@x.com");
    const current = await login("multi@x.com");

    const res = await app.inject({
      method: "GET",
      url: "/me/security/sessions",
      headers: { cookie: current.cookie },
    });
    expect(res.statusCode).toBe(200);
    const sessions = res.json().sessions as Session[];
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    // sanity: they belong to this admin
    expect(await prisma.refreshToken.count({ where: { userId: admin.id, revokedAt: null } })).toBe(
      3,
    );
  });

  it("revokes one own session; another user's id is a 404", async () => {
    await makeAdmin("owner@x.com");
    await login("owner@x.com");
    const current = await login("owner@x.com");

    const list = await app.inject({
      method: "GET",
      url: "/me/security/sessions",
      headers: { cookie: current.cookie },
    });
    const other = (list.json().sessions as Session[]).find((s) => !s.current)!;

    const del = await app.inject({
      method: "DELETE",
      url: `/me/security/sessions/${other.id}`,
      headers: { cookie: current.cookie },
    });
    expect(del.statusCode).toBe(200);
    // now only the current session remains active
    const after = await app.inject({
      method: "GET",
      url: "/me/security/sessions",
      headers: { cookie: current.cookie },
    });
    expect(after.json().sessions as Session[]).toHaveLength(1);

    // a stranger's session id → 404 (no cross-user revoke)
    await makeAdmin("stranger@x.com");
    const stranger = await login("stranger@x.com");
    const strangerSession = (
      await app.inject({
        method: "GET",
        url: "/me/security/sessions",
        headers: { cookie: stranger.cookie },
      })
    ).json().sessions[0] as Session;
    const cross = await app.inject({
      method: "DELETE",
      url: `/me/security/sessions/${strangerSession.id}`,
      headers: { cookie: current.cookie },
    });
    expect(cross.statusCode).toBe(404);
  });

  it("revoke-others leaves exactly the current session", async () => {
    await makeAdmin("purge@x.com");
    await login("purge@x.com");
    await login("purge@x.com");
    const current = await login("purge@x.com");

    const res = await app.inject({
      method: "POST",
      url: "/me/security/sessions/revoke-others",
      headers: { cookie: current.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().revoked).toBe(2);

    const after = await app.inject({
      method: "GET",
      url: "/me/security/sessions",
      headers: { cookie: current.cookie },
    });
    const sessions = after.json().sessions as Session[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.current).toBe(true);
  });

  it("login-history returns only the caller's own attempts", async () => {
    await makeAdmin("me@x.com");
    const mine = await login("me@x.com");
    await makeAdmin("other@x.com");
    await login("other@x.com");

    const res = await app.inject({
      method: "GET",
      url: "/me/security/login-history",
      headers: { cookie: mine.cookie },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<{ email: string }>;
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items.every((i) => i.email === "me@x.com")).toBe(true);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("requires authentication", async () => {
    expect((await app.inject({ method: "GET", url: "/me/security/sessions" })).statusCode).toBe(
      401,
    );
    expect(
      (await app.inject({ method: "GET", url: "/me/security/login-history" })).statusCode,
    ).toBe(401);
  });
});
