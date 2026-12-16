import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/2fa/webauthn/options  (tier 2, public → returns assertion options).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_2fa_webauthn_options.md
 * Depends on: a first factor that returned a challenge.
 *
 * The signed assertion itself needs a real authenticator and is exercised
 * against a fake one in `test/integration/webauthn.test.ts`. What this file
 * covers is the half a browser reaches without one: turning a first-step
 * challenge into options, and refusing everything that is not one.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

describe("POST /auth/2fa/webauthn/options — assertion options for a passkey login", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.26.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

  async function passkeyUser(email: string, credentialIds: string[] = ["cred-a"]) {
    const user = await prisma.user.create({
      data: { email, role: "CUSTOMER", emailVerifiedAt: new Date() },
    });
    for (const credentialId of credentialIds) {
      await prisma.webAuthnCredential.create({
        data: {
          userId: user.id,
          credentialId,
          publicKey: Buffer.from([9]).toString("base64"),
          transports: "internal",
        },
      });
    }
    return user;
  }

  const challengeFor = (userId: string, ctx: "admin" | "customer" = "customer") =>
    app.jwt.sign({ userId, purpose: "2fa", ctx }, { expiresIn: "5m" });

  const options = (challengeToken: string) =>
    app.inject({
      method: "POST",
      url: "/auth/2fa/webauthn/options",
      payload: { challengeToken },
      remoteAddress: ip(),
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 — a challenge for a passkey account returns options bound to that account's credential", async () => {
    const user = await passkeyUser("pk1@b.com");
    const res = await options(challengeFor(user.id));

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      options: { challenge: string; allowCredentials: { id: string }[] };
      token: string;
    };
    expect(body.options.challenge, "the browser needs something to sign").toBeTruthy();
    // Bound to THIS account: the allow-list is what stops a browser offering a
    // passkey belonging to somebody else.
    expect(body.options.allowCredentials.map((c) => c.id)).toEqual(["cred-a"]);
    expect(body.token).toBeTruthy();
  });

  it("S2 200 — a DIFFERENT input: two enrolled passkeys are both offered", async () => {
    const user = await passkeyUser("pk2@b.com", ["cred-x", "cred-y"]);
    const res = await options(challengeFor(user.id));

    expect(res.statusCode).toBe(200);
    const ids = (
      res.json() as { options: { allowCredentials: { id: string }[] } }
    ).options.allowCredentials.map((c) => c.id);
    expect(ids.sort()).toEqual(["cred-x", "cred-y"]);
  });

  it("S3 200 — the response is marked private and un-cacheable", async () => {
    // A per-account challenge sitting in a shared cache would be served to the
    // next person through the same proxy. The handler sets this explicitly.
    const user = await passkeyUser("pk3@b.com");
    const res = await options(challengeFor(user.id));
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("S4 400 — a body with no challengeToken names the field", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/2fa/webauthn/options",
      payload: {},
      remoteAddress: ip(),
    });
    expectValidationError(res, "challengeToken");
  });

  it("S5 401 — a garbage challenge token is refused", async () => {
    expectError(await options("not.a.jwt"), 401);
  });

  it("S6 401 — an expired challenge is refused", async () => {
    const user = await passkeyUser("pk6@b.com");
    const expired = app.jwt.sign(
      { userId: user.id, purpose: "2fa", ctx: "customer" },
      { expiresIn: "-1s" },
    );
    expectError(await options(expired), 401);
  });

  it("S7 🔴 401 — an ordinary access token is not a challenge", async () => {
    // Without the purpose check this endpoint would hand assertion options to
    // anybody holding a live session, which is the wrong direction of trust:
    // the challenge exists precisely because no session has been issued yet.
    const user = await passkeyUser("pk7@b.com");
    expectError(await options(app.jwt.sign({ userId: user.id })), 401);
  });

  it("S8 🔴 401 — a webauthn-auth token cannot be recycled as a first-step challenge", async () => {
    const user = await passkeyUser("pk8@b.com");
    const first = await options(challengeFor(user.id));
    const authToken = (first.json() as { token: string }).token;

    // It is a `purpose: "webauthn-auth"` token. Only `purpose: "2fa"` opens
    // this door, so the second-step token cannot walk back to the first step.
    expectError(await options(authToken), 401);
  });

  it("S9 — an account with no passkey is refused, not 500, and says nothing about credentials", async () => {
    const user = await prisma.user.create({
      data: { email: "nopk@b.com", role: "CUSTOMER", emailVerifiedAt: new Date() },
    });
    const res = await options(challengeFor(user.id));

    // 400, not 401 and not 500. Worth pinning the number: the route declares
    // only 200/401/429, so this status has no response schema of its own and
    // rides the error handler's envelope — which is correct, and is exactly the
    // kind of thing that silently becomes a 500 when a serialiser is added.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code, "the standard envelope, not a bare message").toBeTruthy();
  });

  it("S10 200 — the body carries no credential material", async () => {
    const user = await passkeyUser("pk10@b.com");
    const res = await options(challengeFor(user.id));
    // `publicKey` is not secret, but nothing in the forbidden list belongs here
    // either, and the token in the body must not be a session token — S7/S8 of
    // two-factor.test.ts is the other half of that.
    expectNoPii(res.json());
  });

  it("S10b round-trip — the minted token carries this account and the very challenge it just issued", async () => {
    // The server keeps NO state between this call and POST /auth/2fa: the
    // challenge it will check a signature against is the one it signed into the
    // token. The token IS the persistence, so the read-back is verifying it with
    // the server's own key, exactly as a row is read back through Prisma.
    //
    // Written this way after the obvious version turned out to prove nothing.
    // Handing the token to POST /auth/2fa and asserting a `webauthn` LoginAttempt
    // looked like a round-trip and passed identically with the string
    // "garbage-not-a-token", because the branch is chosen by `params.webauthn`
    // being present and BOTH an unreadable token and a bad signature are caught
    // by the same `catch` and recorded the same way. There is no observable
    // difference between them at the endpoint, so the assertion has to be made
    // where one exists.
    const user = await passkeyUser("pk10b@b.com");
    const res = await options(challengeFor(user.id));
    const body = res.json() as { options: { challenge: string }; token: string };

    const decoded = app.jwt.verify<{
      userId: string;
      purpose: string;
      challenge: string;
    }>(body.token);

    expect(decoded.userId, "bound to the account the challenge named").toBe(user.id);
    expect(decoded.purpose, "its own purpose — not a session, not a 2FA challenge").toBe(
      "webauthn-auth",
    );
    expect(
      decoded.challenge,
      "the browser signs options.challenge, so the token must carry that same value",
    ).toBe(body.options.challenge);
  });

  it("S11 401 — a challenge token cannot act as a session cookie", async () => {
    const user = await passkeyUser("pk11@b.com");
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${challengeFor(user.id)}` },
    });
    expectError(res, 401, "UNAUTHORIZED");
  });
});
