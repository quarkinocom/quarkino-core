import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — GET /auth/me  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/auth/GET_auth_me.md
 * Depends on: a valid session (POST /auth/otp/verify).
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { expectNoPii, expectError } = await import("../../helpers/contract.js");
const { prisma } = await import("../../helpers/db.js");

describe("GET /auth/me", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.22.0.${++ipCounter}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function loginCookie(email: string): Promise<string> {
    const address = ip();
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
      remoteAddress: address,
    });
    const code = (
      mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as {
        code?: string;
      }
    )?.code;
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code },
      remoteAddress: address,
    });
    return `access_token=${cookie(res, "access_token")}`;
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 401 — no session cookie is rejected", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/me" });
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("S2 401 — a garbage token is rejected", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: "access_token=not.a.jwt" },
    });
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("S2b 401 — an expired token is rejected", async () => {
    const user = await prisma.user.create({ data: { email: "stale-me@b.com", role: "CUSTOMER" } });
    const expired = app.jwt.sign({ userId: user.id }, { expiresIn: "-1s" });
    expectError(
      await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: `access_token=${expired}` },
      }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S2c 🔴 401 — a 2FA challenge token is not a session", async () => {
    // The challenge travels in a RESPONSE BODY, not an HttpOnly cookie, so it is
    // the token most likely to end up in a log or an error tracker. If the guard
    // did not check `purpose`, holding one would be a complete second-factor
    // bypass: the first factor hands it to you before the second is asked for.
    const user = await prisma.user.create({ data: { email: "chal-me@b.com", role: "CUSTOMER" } });
    const challenge = app.jwt.sign({ userId: user.id, purpose: "2fa", ctx: "customer" });
    expectError(
      await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { cookie: `access_token=${challenge}` },
      }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S3 200 — returns the authenticated user's profile", async () => {
    const ck = await loginCookie("me@b.com");
    const res = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: ck } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ email: "me@b.com" });
    // Never leaks credential material. The shared helper walks the body at every
    // depth against the whole forbidden-key list, where the string match it
    // replaces only looked for two keys and would have missed a nested one.
    expectNoPii(res.json());
  });

  it("S4 200 — a DIFFERENT input: `impersonated` is present and false for an ordinary session", async () => {
    // ALWAYS present (M34 T34.1a AC5). A client that had to infer "not
    // impersonated" from a MISSING field would render a support session as an
    // ordinary one the first time the field was omitted by accident, and the
    // whole point is that the fact is unmistakable. `toHaveProperty` rather
    // than a falsy check, because `undefined` is falsy and is the bug.
    const ck = await loginCookie("plain-me@b.com");
    const res = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: ck } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("impersonated", false);
    expect(res.json()).toHaveProperty("impersonator", null);
  });

  it("S5 🔴 401 — a session issued before the account was disabled stops working at once", async () => {
    // The guard re-loads the user on every request rather than trusting the
    // ~15-minute token, so deactivating an account takes effect on its very next
    // request instead of whenever the token happens to expire.
    const ck = await loginCookie("disabled-me@b.com");
    await prisma.user.update({
      where: { email: "disabled-me@b.com" },
      data: { status: "DISABLED" },
    });
    expectError(
      await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: ck } }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S6 🔴 401 — a soft-deleted account cannot be read back as a profile", async () => {
    const ck = await loginCookie("erased-me@b.com");
    await prisma.user.update({
      where: { email: "erased-me@b.com" },
      data: { deletedAt: new Date() },
    });
    // A scrubbed tombstone must never be served back as a profile.
    expectError(
      await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: ck } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
