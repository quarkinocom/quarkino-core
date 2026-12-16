import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeNotifyMock, makeQueueMocks } from "../helpers/queue-mocks.js";

vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => makeNotifyMock());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { giveSystemRole } = await import("../helpers/actors.js");
const { hashPassword } = await import("../../src/utils/password.js");

/**
 * Which session is the one acting, as a BROWSER presents it (#1298).
 *
 * `refresh_token` is set with `Path=/auth`, so a browser sends it to
 * `/auth/...` and to nothing else. Four handlers outside that path read it to
 * learn which session was making the request, and so never learnt it: a
 * password change and "sign out everywhere else" ended the acting session with
 * the rest, the session list marked none as current, and an admin's sign-out
 * revoked nothing.
 *
 * Every endpoint test of them passed, because `app.inject` was handed every
 * cookie on every path. This file's client sends a cookie where a browser
 * would, by its path.
 */

const PASSWORD = "a-known-fixture-password-1!";

interface Jar {
  name: string;
  value: string;
  path: string;
}

let address = 0;

/** A client that keeps cookies and sends each only under its own path. */
function browser(app: FastifyInstance) {
  const jar: Jar[] = [];
  address += 1;
  const remoteAddress = `10.62.${Math.floor(address / 250)}.${address % 250}`;
  const send = async (
    method: "GET" | "POST" | "PATCH",
    url: string,
    payload?: Record<string, unknown>,
  ) => {
    const cookie = jar
      .filter((c) => url === c.path || url.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const res = await app.inject({
      method,
      url,
      remoteAddress,
      ...(cookie ? { headers: { cookie } } : {}),
      ...(payload ? { payload } : {}),
    });
    for (const set of res.cookies) {
      const at = jar.findIndex((c) => c.name === set.name);
      if (at !== -1) jar.splice(at, 1);
      if (set.value)
        jar.push({
          name: set.name,
          value: set.value,
          path: typeof set.path === "string" ? set.path : "/",
        });
    }
    return res;
  };
  return {
    send,
    sends: (name: string, url: string) =>
      jar.some((c) => c.name === name && (c.path === "/" || url.startsWith(`${c.path}/`))),
    cookie: (name: string) => jar.find((c) => c.name === name)?.value,
  };
}

describe("the acting session, as a browser presents it (#1298)", () => {
  let app: FastifyInstance;
  let email: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    email = "admin@example.test";
    const user = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        emailVerifiedAt: new Date(),
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    await giveSystemRole(user.id, "super_admin");
  });

  async function signedIn() {
    const client = browser(app);
    const res = await client.send("POST", "/admin/auth/login", { email, password: PASSWORD });
    expect(res.statusCode).toBe(200);
    return client;
  }
  const live = async (client: ReturnType<typeof browser>) =>
    (await client.send("GET", "/admin/auth/me")).statusCode === 200;

  it("the premise: a browser sends the refresh cookie to /auth and to nothing under /admin or /me", async () => {
    const client = await signedIn();
    expect(client.sends("refresh_token", "/auth/refresh")).toBe(true);
    expect(client.sends("refresh_token", "/admin/auth/me")).toBe(false);
    expect(client.sends("refresh_token", "/me/security/sessions")).toBe(false);
    expect(client.sends("access_token", "/admin/auth/me")).toBe(true);
  });

  it("a password change keeps the session that made it, and ends the other", async () => {
    const acting = await signedIn();
    const other = await signedIn();

    const res = await acting.send("PATCH", "/admin/auth/me", {
      currentPassword: PASSWORD,
      newPassword: "another-known-password-2!",
    });

    expect(res.statusCode).toBe(200);
    expect(await live(acting)).toBe(true);
    expect(await live(other)).toBe(false);
  });

  it("signing out everywhere else keeps the session that asked", async () => {
    const acting = await signedIn();
    const other = await signedIn();

    const res = await acting.send("POST", "/me/security/sessions/revoke-others");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ revoked: 1 });
    expect(await live(acting)).toBe(true);
    expect(await live(other)).toBe(false);
  });

  it("the session list marks the acting session, and only it, as current", async () => {
    const acting = await signedIn();
    await signedIn();

    const res = await acting.send("GET", "/me/security/sessions");

    expect(res.statusCode).toBe(200);
    const sessions = (res.json() as { sessions: { current: boolean }[] }).sessions;
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((session) => session.current)).toHaveLength(1);
  });

  it("an admin's sign-out ends the session, so its refresh token opens nothing", async () => {
    const acting = await signedIn();
    const refreshToken = acting.cookie("refresh_token")!;

    const res = await acting.send("POST", "/admin/auth/logout");

    expect(res.statusCode).toBe(200);
    expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
    // Somebody who copied the cookie before the sign-out holds nothing.
    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refreshToken}` },
    });
    expect(replay.statusCode).toBe(401);
  });
});
