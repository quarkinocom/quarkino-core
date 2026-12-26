import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A session as tokens, for a client that is not a browser (M80 T80.11).
 *
 * A browser's session is two HttpOnly cookies it never reads. An installed
 * app has no cookie jar worth the name and a keystore: it asks for its session
 * with `X-Session-Transport: token`, is answered the tokens in the body and no
 * cookie, and sends `Authorization: Bearer` from then on.
 *
 * What this file holds is that the two transports are the SAME session
 * machinery with a different envelope: rotation, reuse detection, revocation
 * and the lifetimes are one implementation, and a session never changes
 * transport after the sign-in that opened it. The other three sign-in paths
 * make the envelope's two assertions in their own files (`S-T`).
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase, prisma } = await import("../../helpers/db.js");
const { expectError } = await import("../../helpers/contract.js");
const { TOKEN_TRANSPORT, bearer, expectCookieSession, expectTokenSession } =
  await import("../../helpers/token-transport.js");

describe("X-Session-Transport: token", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.81.0.${++ipCounter}`;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  /** Sign in with a code, on the transport the headers ask for. */
  async function verify(email: string, headers: Record<string, string> = {}) {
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
    return app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      headers,
      payload: { email, code },
      remoteAddress: address,
    });
  }

  const tokenSession = async (email: string, extra: Record<string, string> = {}) =>
    expectTokenSession(app, await verify(email, { ...TOKEN_TRANSPORT, ...extra }), email);

  const refresh = (
    refreshToken: string | undefined,
    headers: Record<string, string> = TOKEN_TRANSPORT,
  ) =>
    app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers,
      ...(refreshToken === undefined ? {} : { payload: { refreshToken } }),
    });

  const me = (headers: Record<string, string>) =>
    app.inject({ method: "GET", url: "/auth/me", headers });

  describe("sign-in", () => {
    it("AC1: the session is in the body and no cookie is set; without the header, the reverse", async () => {
      const session = await tokenSession("app@b.com");
      const row = await prisma.refreshToken.findFirstOrThrow();
      expect(row.transport).toBe("token");
      // The raw token is answered once and stored only as its hash.
      expect(row.tokenHash).not.toBe(session.refreshToken);

      expectCookieSession(await verify("browser@b.com"));
      const browserRow = await prisma.refreshToken.findFirstOrThrow({
        where: { user: { email: "browser@b.com" } },
      });
      expect(browserRow.transport).toBe("cookie");
    });

    it.each([
      ["upper case", { "x-session-transport": "TOKEN" }, "token"],
      ["a value that is not a transport", { "x-session-transport": "bearer" }, "cookie"],
      ["an empty value", { "x-session-transport": "" }, "cookie"],
    ])("the header's value, %s, is %s transport", async (_name, headers, transport) => {
      const res = await verify("value@b.com", headers);
      expect(res.statusCode).toBe(200);
      expect((await prisma.refreshToken.findFirstOrThrow()).transport).toBe(transport);
      expect(res.json().accessToken === undefined).toBe(transport === "cookie");
    });

    it("AC9: a device id is stored as sent; one that is too long or malformed is ignored, not refused", async () => {
      await tokenSession("device@b.com", { "x-device-id": "3f2c9a10-77aa-4c1e-9d2b-000000000001" });
      expect((await prisma.refreshToken.findFirstOrThrow()).deviceId).toBe(
        "3f2c9a10-77aa-4c1e-9d2b-000000000001",
      );

      for (const [email, bad] of [
        ["long@b.com", "d".repeat(129)],
        ["short@b.com", "short"],
        ["markup@b.com", "<script>alert(1)</script>"],
        ["spaces@b.com", "my phone number one"],
      ] as const) {
        await tokenSession(email, { "x-device-id": bad });
        const row = await prisma.refreshToken.findFirstOrThrow({ where: { user: { email } } });
        expect(row.deviceId, bad.slice(0, 20)).toBeNull();
      }
    });

    it("AC10: the lifetimes answered are the instance's own, the same a cookie session gets", async () => {
      const res = await verify("ttl@b.com", TOKEN_TRANSPORT);
      const cookieRes = await verify("ttl-cookie@b.com");
      const maxAge = (name: string) => cookieRes.cookies.find((c) => c.name === name)?.maxAge;
      expect(res.json().expiresInSeconds).toBe(maxAge("access_token"));
      expect(res.json().refreshExpiresInSeconds).toBe(maxAge("refresh_token"));
    });
  });

  describe("the access token", () => {
    it("AC4: an expired one is 401 `auth.access_expired`, told apart from a missing or malformed one", async () => {
      const user = await prisma.user.create({ data: { email: "stale@b.com", role: "CUSTOMER" } });
      const expired = app.jwt.sign({ userId: user.id }, { expiresIn: "-1s" });

      const stale = await me(bearer(expired));
      expectError(stale, 401, "UNAUTHORIZED");
      expect(stale.json().error.key).toBe("auth.access_expired");
      // The same for a browser: the key is about the token, not its envelope.
      const staleCookie = await me({ cookie: `access_token=${expired}` });
      expect(staleCookie.json().error.key).toBe("auth.access_expired");

      for (const headers of [{}, bearer("not-a-token"), { authorization: "Basic abc" }]) {
        const res = await me(headers);
        expectError(res, 401, "UNAUTHORIZED");
        expect(res.json().error.key).toBe("auth.missing_or_invalid_access_token");
      }
    });

    it("AC5: a request with both a session cookie and a bearer header is 400, on a guest route too", async () => {
      const session = await tokenSession("both@b.com");
      const headers = {
        ...bearer(session.accessToken),
        cookie: `access_token=${session.accessToken}`,
      };

      const res = await me(headers);
      expectError(res, 400, "BAD_REQUEST");
      expect(res.json().error.key).toBe("auth.two_transports");
    });

    it("AC8: a bearer write that names a foreign origin is not a cross-site write, and is served", async () => {
      const session = await tokenSession("origin@b.com");
      const foreign = "https://evil.example.com";

      const asBearer = await app.inject({
        method: "POST",
        url: "/auth/logout-all",
        headers: { ...bearer(session.accessToken), origin: foreign },
      });
      expect(asBearer.statusCode).toBe(200);
      expect(asBearer.headers["set-cookie"], "a bearer logout cleared cookies").toBeUndefined();

      // The control: the same write with a cookie IS one, and is refused.
      const cookieRes = await verify("origin-cookie@b.com");
      const access = cookieRes.cookies.find((c) => c.name === "access_token")!.value;
      const asCookie = await app.inject({
        method: "POST",
        url: "/auth/logout-all",
        headers: { cookie: `access_token=${access}`, origin: foreign },
      });
      expect(asCookie.statusCode).toBe(403);
      expect(asCookie.json().error.key).toBe("auth.origin_not_allowed");
    });
  });

  describe("POST /auth/refresh", () => {
    it("rotates in the body: a new pair, no cookie, and the device carried over", async () => {
      const session = await tokenSession("rotate@b.com", { "x-device-id": "device-rotate-01" });

      const res = await refresh(session.refreshToken);
      expect(res.statusCode).toBe(200);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.headers["cache-control"]).toContain("no-store");
      const next = res.json();
      expect(next.refreshToken).not.toBe(session.refreshToken);
      expect((await me(bearer(next.accessToken))).statusCode).toBe(200);

      const live = await prisma.refreshToken.findFirstOrThrow({ where: { revokedAt: null } });
      expect(live.transport).toBe("token");
      expect(live.deviceId, "the rotation forgot the device").toBe("device-rotate-01");
    });

    it("AC3: a rotated refresh token replayed after its window revokes the family, and answers `auth.refresh_reused`", async () => {
      const session = await tokenSession("reuse@b.com");
      const next = (await refresh(session.refreshToken)).json();
      await prisma.refreshToken.updateMany({
        where: { replacedByTokenId: { not: null } },
        data: { revokedAt: new Date(Date.now() - 31_000) },
      });

      const replay = await refresh(session.refreshToken);
      expectError(replay, 401, "UNAUTHORIZED");
      expect(replay.json().error.key).toBe("auth.refresh_reused");

      expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
      // The thief's replay ends the rightful holder's new pair too: both the
      // refresh token and, on its next request, the access token.
      expect((await refresh(next.refreshToken)).statusCode).toBe(401);
      expect((await me(bearer(next.accessToken))).statusCode).toBe(401);
    });

    it("no refresh token in the body is 401 `auth.refresh_missing`, and a cookie beside it is not a fallback", async () => {
      const cookieRes = await verify("fallback@b.com");
      const cookieRefresh = cookieRes.cookies.find((c) => c.name === "refresh_token")!.value;

      const res = await refresh(undefined, {
        ...TOKEN_TRANSPORT,
        cookie: `refresh_token=${cookieRefresh}`,
      });
      expectError(res, 401, "UNAUTHORIZED");
      expect(res.json().error.key).toBe("auth.refresh_missing");
      expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(1);
    });

    it("🔒 a session does not change transport: neither token is honoured the other way round", async () => {
      const session = await tokenSession("cross@b.com");
      const cookieRes = await verify("cross-cookie@b.com");
      const cookieRefresh = cookieRes.cookies.find((c) => c.name === "refresh_token")!.value;

      // A cookie session's refresh token, presented in a body for tokens.
      const cookieAsToken = await refresh(cookieRefresh);
      expectError(cookieAsToken, 401, "UNAUTHORIZED");
      expect(cookieAsToken.json().error.key).toBe("auth.refresh_invalid");

      // A token session's refresh token, presented as a cookie.
      const tokenAsCookie = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${session.refreshToken}` },
      });
      expectError(tokenAsCookie, 401, "UNAUTHORIZED");
      expect(tokenAsCookie.headers["set-cookie"]).toBeUndefined();

      // Neither refusal spent or revoked anything: both sessions still rotate
      // on their own transport.
      expect((await refresh(session.refreshToken)).statusCode).toBe(200);
      const ownWay = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${cookieRefresh}` },
      });
      expect(ownWay.statusCode).toBe(200);
    });

    it("a cookie refresh answers no token in its body, as it always did", async () => {
      const cookieRes = await verify("plain@b.com");
      const cookieRefresh = cookieRes.cookies.find((c) => c.name === "refresh_token")!.value;
      const res = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${cookieRefresh}` },
      });
      expect(res.json()).toEqual({ message: "Session refreshed." });
    });
  });

  describe("POST /auth/logout", () => {
    const logout = (refreshToken?: string) =>
      app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: TOKEN_TRANSPORT,
        ...(refreshToken === undefined ? {} : { payload: { refreshToken } }),
      });

    it("revokes the session named in the body, sets no cookie, and the access token stops at once", async () => {
      const session = await tokenSession("bye@b.com");
      const res = await logout(session.refreshToken);
      expect(res.statusCode).toBe(200);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
      expect((await me(bearer(session.accessToken))).statusCode).toBe(401);
    });

    it("AC6: a refresh token already revoked, unknown, or absent is still a 200", async () => {
      const session = await tokenSession("twice@b.com");
      expect((await logout(session.refreshToken)).statusCode).toBe(200);
      expect((await logout(session.refreshToken)).statusCode).toBe(200);
      expect((await logout("never-issued-refresh-token-0000")).statusCode).toBe(200);
      expect((await logout()).statusCode).toBe(200);
    });
  });

  describe("the session directory", () => {
    it("AC7: lists a token session with its transport and device, and revoking it there ends its access token", async () => {
      const phone = await tokenSession("list@b.com", { "x-device-id": "phone-0000-0001" });
      // A second session of the same person, in a browser.
      const browser = await verify("list@b.com");
      const cookie = `access_token=${browser.cookies.find((c) => c.name === "access_token")!.value}`;

      const list = await app.inject({
        method: "GET",
        url: "/me/security/sessions",
        headers: { cookie },
      });
      expect(list.statusCode).toBe(200);
      const sessions = list.json().sessions as {
        id: string;
        transport: string;
        deviceId: string | null;
      }[];
      expect(sessions.map((s) => [s.transport, s.deviceId]).sort()).toEqual([
        ["cookie", null],
        ["token", "phone-0000-0001"],
      ]);

      expect((await me(bearer(phone.accessToken))).statusCode).toBe(200);
      const phoneSession = sessions.find((s) => s.transport === "token")!;
      const revoke = await app.inject({
        method: "DELETE",
        url: `/me/security/sessions/${phoneSession.id}`,
        headers: { cookie },
      });
      expect(revoke.statusCode).toBeLessThan(300);

      // The next request, not the next expiry: the same bound a cookie session has (#864).
      expect((await me(bearer(phone.accessToken))).statusCode).toBe(401);
      expect((await me({ cookie })).statusCode).toBe(200);
      // Last, because of what it does: a revoked refresh token presented again
      // is read as theft on either transport, and ends every session.
      expect((await refresh(phone.refreshToken)).statusCode).toBe(401);
    });

    it("a bearer session reads its own directory, and is marked current there", async () => {
      const session = await tokenSession("mine@b.com");
      const list = await app.inject({
        method: "GET",
        url: "/me/security/sessions",
        headers: bearer(session.accessToken),
      });
      expect(list.statusCode).toBe(200);
      expect(list.json().sessions).toHaveLength(1);
      expect(list.json().sessions[0]).toMatchObject({ transport: "token", kind: "device" });
    });
  });

  describe("step-up", () => {
    const changeEmail = (headers: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/me/profile/email",
        headers,
        payload: { email: "new-address@b.com" },
      });

    it("the proof a sign-in opens is answered in the body, and accepted as X-Step-Up-Token", async () => {
      const session = await tokenSession("stepup@b.com");

      const without = await changeEmail(bearer(session.accessToken));
      expect(without.statusCode).toBe(403);
      expect(without.json().error.code).toBe("STEP_UP_REQUIRED");

      const withProof = await changeEmail({
        ...bearer(session.accessToken),
        "x-step-up-token": session.stepUpToken,
      });
      expect(withProof.statusCode, withProof.body.slice(0, 200)).toBe(200);
    });

    it("🔒 another person's proof, or an access token in its place, is not one", async () => {
      const session = await tokenSession("victim@b.com");
      const other = await tokenSession("other@b.com");

      for (const proof of [other.stepUpToken, session.accessToken, "garbage"]) {
        const res = await changeEmail({
          ...bearer(session.accessToken),
          "x-step-up-token": proof,
        });
        expect(res.statusCode, proof.slice(0, 12)).toBe(403);
      }
    });
  });

  describe("the OpenAPI document", () => {
    it("declares bearerAuth, and offers it beside cookieAuth on every operation that has one", async () => {
      const spec = app.swagger() as unknown as {
        components: { securitySchemes: Record<string, { type: string; scheme?: string }> };
        paths: Record<string, Record<string, { security?: Record<string, unknown[]>[] }>>;
      };
      expect(spec.components.securitySchemes.bearerAuth).toMatchObject({
        type: "http",
        scheme: "bearer",
      });

      let secured = 0;
      const cookieOnly: string[] = [];
      for (const [path, operations] of Object.entries(spec.paths)) {
        for (const [method, operation] of Object.entries(operations)) {
          const schemes = (operation.security ?? []).flatMap((entry) => Object.keys(entry));
          if (!schemes.includes("cookieAuth")) continue;
          secured += 1;
          if (!schemes.includes("bearerAuth")) cookieOnly.push(`${method.toUpperCase()} ${path}`);
        }
      }
      expect(secured, "no operation declares cookieAuth: the walk read nothing").toBeGreaterThan(
        300,
      );
      expect(cookieOnly).toEqual([]);
    });
  });
});
