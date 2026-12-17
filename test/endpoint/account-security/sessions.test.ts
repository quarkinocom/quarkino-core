import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the session directory (tier 2, user).
 *   GET    /me/security/sessions               → docs/endpoints/scenarios/account-security/GET_me_security_sessions.md
 *   DELETE /me/security/sessions/{id}          → docs/endpoints/scenarios/account-security/DELETE_me_security_sessions_id.md
 *   POST   /me/security/sessions/revoke-others → docs/endpoints/scenarios/account-security/POST_me_security_sessions_revoke-others.md
 *
 * 🔴 A session is NOT a `prisma.session` row — there is no such model. It is a
 * rotation chain of `RefreshToken` rows, and the id in this directory is the
 * head row's id. So every fixture here mints a real pair through
 * `issueTokenPair`; `asUser` alone signs a JWT with no session row behind it and
 * would list as nothing.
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
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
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

/** A real session: an access token, a refresh token, and the row behind them. */
async function session(userId: string, meta: { ipAddress?: string; userAgent?: string } = {}) {
  const pair = await issueTokenPair(app, userId, meta);
  return {
    id: pair.refreshTokenId,
    access: pair.accessToken,
    refresh: pair.refreshToken,
    cookie: `access_token=${pair.accessToken}; refresh_token=${pair.refreshToken}`,
  };
}

const list = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/security/sessions${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const revoke = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/security/sessions/${id}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const revokeOthers = (cookie?: string) =>
  app.inject({
    method: "POST",
    url: "/me/security/sessions/revoke-others",
    ...(cookie ? { headers: { cookie } } : {}),
  });

describe("GET /me/security/sessions — the caller's active devices", () => {
  it("S1 200 — one session, flagged as the current one", async () => {
    const user = await asUser(app);
    const mine = await session(user.id, { ipAddress: "10.1.2.3", userAgent: "Firefox/1" });

    const res = await list(mine.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { sessions: { id: string; current: boolean }[]; total: number };
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]).toMatchObject({
      id: mine.id,
      current: true,
      kind: "device",
      ipAddress: "10.1.2.3",
      userAgent: "Firefox/1",
      supportOperator: null,
    });
  });

  it("S2 200 — a DIFFERENT input: three sessions, exactly one current", async () => {
    const user = await asUser(app);
    const mine = await session(user.id, { userAgent: "phone" });
    await session(user.id, { userAgent: "laptop" });
    await session(user.id, { userAgent: "tablet" });

    const body = (await list(mine.cookie)).json() as {
      sessions: { id: string; current: boolean }[];
      total: number;
    };
    expect(body.total).toBe(3);
    expect(body.sessions.filter((s) => s.current)).toHaveLength(1);
    expect(body.sessions.find((s) => s.current)!.id).toBe(mine.id);
  });

  it("S3 🔴 200 — the access token alone names the current session (#1298)", async () => {
    // What a browser sends here: the refresh cookie's path is `/auth`, so it
    // never arrives. The access token carries its session's id (#864), and
    // that is what `current` is read from. It was read from the refresh
    // cookie, so in a browser no row was ever the current one.
    const user = await asUser(app);
    await session(user.id);
    const mine = await session(user.id);
    const res = await list(`access_token=${mine.access}`);
    const body = res.json() as { sessions: { id: string; current: boolean }[] };
    expect(body.sessions.filter((s) => s.current).map((s) => s.id)).toEqual([mine.id]);
  });

  it("S3a 200 — a token that names no session flags none: nothing is guessed", async () => {
    // `asUser` signs a token with no row behind it. Flagging one anyway would
    // put "this device" against a session the person is not using.
    const user = await asUser(app);
    await session(user.id);
    const body = (await list(user.cookie)).json() as { sessions: { current: boolean }[] };
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions.every((s) => s.current === false)).toBe(true);
  });

  it("S4 200 — pagination bounds and the empty set", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    await session(user.id);

    const page2 = (await list(mine.cookie, "?page=2&pageSize=1")).json() as {
      sessions: unknown[];
      page: number;
      pageSize: number;
      total: number;
    };
    expect(page2.page).toBe(2);
    expect(page2.pageSize).toBe(1);
    expect(page2.total).toBe(2);
    expect(page2.sessions).toHaveLength(1);

    const beyond = (await list(mine.cookie, "?page=99&pageSize=10")).json() as {
      sessions: unknown[];
      total: number;
    };
    expect(beyond.sessions, "past the end is an empty page, not an error").toEqual([]);
    expect(beyond.total).toBe(2);
  });

  it("S5 200 — a revoked session leaves the directory", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const other = await session(user.id);

    await revoke(mine.cookie, other.id);
    const body = (await list(mine.cookie)).json() as { sessions: { id: string }[]; total: number };
    expect(body.sessions.map((s) => s.id)).toEqual([mine.id]);
    expect(body.total).toBe(1);
  });

  it("S6 401 — no credentials", async () => {
    expectError(await list(undefined), 401, "UNAUTHORIZED");
  });

  it("S7 🔴 200 — one account never sees another's sessions", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const mine = await session(alice.id);
    const bobs = await session(bob.id);

    const body = (await list(mine.cookie)).json() as { sessions: { id: string }[]; total: number };
    expect(body.total).toBe(1);
    expect(body.sessions.some((s) => s.id === bobs.id)).toBe(false);
  });

  it("S8 🔴 200 — no token material reaches the body", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const res = await list(mine.cookie);
    expectNoPii(res.json());
    // The raw refresh token and its hash are both absent — the listing can flag
    // `current` without exposing either, which is the point of hashing it.
    expect(res.body).not.toContain(mine.refresh);
    const row = await prisma.refreshToken.findUniqueOrThrow({ where: { id: mine.id } });
    expect(res.body).not.toContain(row.tokenHash);
  });
});

describe("DELETE /me/security/sessions/{id} — end one device", () => {
  it("S1 200 round-trip 🔴 — the revoked session's refresh token stops rotating (AC1)", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const doomed = await session(user.id);

    expect((await revoke(mine.cookie, doomed.id)).statusCode).toBe(200);

    const row = await prisma.refreshToken.findUniqueOrThrow({ where: { id: doomed.id } });
    expect(row.revokedAt).not.toBeNull();
    // The behaviour, not the column: the revoked device cannot renew itself.
    const rotate = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${doomed.refresh}` },
    });
    expect(rotate.statusCode, "a revoked session must not be able to rotate").toBe(401);
  });

  it("S2 200 🔴 — revocation follows the ROTATION CHAIN, not just the listed row", async () => {
    // The race the service exists to close: the directory shows row X, the
    // browser rotates X into Y before the click lands, and revoking X alone
    // would leave Y live with nothing anywhere saying so.
    const user = await asUser(app);
    const mine = await session(user.id);
    const doomed = await session(user.id);

    const rotated = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${doomed.refresh}` },
    });
    const successor = rotated.cookies.find((c) => c.name === "refresh_token")!.value;

    // Revoke the id the directory showed BEFORE the rotation.
    expect((await revoke(mine.cookie, doomed.id)).statusCode).toBe(200);

    const stillAlive = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${successor}` },
    });
    expect(stillAlive.statusCode, "the descendant must die with its ancestor").toBe(401);
  });

  it("S3 404 — an id that does not exist", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    expectError(await revoke(mine.cookie, "clfakefakefakefake"), 404);
  });

  it("S4 🔴 404 — another account's session, and it survives (AC3)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const mine = await session(alice.id);
    const bobs = await session(bob.id);

    expectError(await revoke(mine.cookie, bobs.id), 404);
    const row = await prisma.refreshToken.findUniqueOrThrow({ where: { id: bobs.id } });
    expect(row.revokedAt, "Bob's session must survive Alice's request").toBeNull();
    const bobStillIn = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${bobs.refresh}` },
    });
    expect(bobStillIn.statusCode).toBe(200);
  });

  it("S5 401 — no credentials, and nothing is revoked", async () => {
    const user = await asUser(app);
    const target = await session(user.id);
    expectError(await revoke(undefined, target.id), 401, "UNAUTHORIZED");
    expect(
      (await prisma.refreshToken.findUniqueOrThrow({ where: { id: target.id } })).revokedAt,
    ).toBeNull();
  });

  it("S6 200 — a DIFFERENT input: revoking the CURRENT session is allowed", async () => {
    // Signing yourself out from the directory. It must not be a special case
    // that silently no-ops, or the row stays live and the person believes it did not.
    const user = await asUser(app);
    const mine = await session(user.id);

    expect((await revoke(mine.cookie, mine.id)).statusCode).toBe(200);
    expect(
      (await prisma.refreshToken.findUniqueOrThrow({ where: { id: mine.id } })).revokedAt,
    ).not.toBeNull();
  });

  it("S7 200 — revoking twice is idempotent, not a 404", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const doomed = await session(user.id);
    expect((await revoke(mine.cookie, doomed.id)).statusCode).toBe(200);
    // Still theirs, still found — a revoked row is not a missing one.
    expect((await revoke(mine.cookie, doomed.id)).statusCode).toBe(200);
  });

  // #864: revocation stopped the session RENEWING itself and left
  // it fully authenticated for the rest of its 15-minute access token. The
  // revoked device can read the account and call revoke-others on the owner.
  it("S8 the revoked device is locked out on its very next request (AC1) (#864)", async () => {
    // AC1 asks for this specifically: assert with the revoked cookie, not by
    // reading the list back. `revoke this device` is a security action taken
    // BECAUSE the device is not trusted.
    const user = await asUser(app);
    const mine = await session(user.id);
    const doomed = await session(user.id);

    await revoke(mine.cookie, doomed.id);

    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${doomed.access}` },
    });
    expect(res.statusCode, "a revoked session must not still be able to read the account").toBe(
      401,
    );

    // 🔴 The part that made this more than a shortened window, driven rather
    // than argued: the revoked device could call `revoke-others` and end every
    // legitimate session on the account, INCLUDING the one that had just
    // revoked it. The owner's response to a compromise handed the attacker the
    // last word, which turns a containment action into a denial of service
    // against the rightful owner.
    const counterAttack = await app.inject({
      method: "POST",
      url: "/me/security/sessions/revoke-others",
      headers: { cookie: `access_token=${doomed.access}` },
    });
    expect(counterAttack.statusCode, "a revoked session must not revoke anything").toBe(401);

    // And the session that did the revoking is untouched — the positive control,
    // because a guard that refused everybody would satisfy both assertions above
    // and lock the owner out of their own account.
    const owner = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: mine.cookie },
    });
    expect(owner.statusCode, "the session that revoked is still live").toBe(200);
  });

  it("S9 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const doomed = await session(user.id);
    expectNoPii((await revoke(mine.cookie, doomed.id)).json());
  });
});

describe("POST /me/security/sessions/revoke-others — keep this one, end the rest", () => {
  it("S1 200 round-trip 🔴 — every other session dies and this one lives (AC2)", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const a = await session(user.id);
    const b = await session(user.id);

    const res = await revokeOthers(mine.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ revoked: 2 });

    // 🔴 ORDER MATTERS HERE, and the first version of this test got it wrong.
    // Presenting a revoked refresh token is defined as evidence of theft, so
    // `/auth/refresh` responds by revoking the WHOLE chain for that account.
    // Probing the dead sessions first therefore kills the caller's own, and the
    // test then reports "revoke-others killed the calling session" — a true
    // observation about a state the test itself created.
    //
    // So the caller's survival is asserted FIRST, behaviourally...
    const mineStillWorks = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${mine.refresh}` },
    });
    expect(mineStillWorks.statusCode, "the calling session must survive").toBe(200);

    // ...and the others are confirmed dead from their rows, which asks the same
    // question without setting off theft detection.
    for (const [name, other] of [
      ["a", a],
      ["b", b],
    ] as const) {
      const row = await prisma.refreshToken.findUniqueOrThrow({ where: { id: other.id } });
      expect(row.revokedAt, `session ${name} must be revoked`).not.toBeNull();
    }
  });

  it("S1b 401 🔴 — a session ended here and presented afterwards is refused, and ends nothing else", async () => {
    // The behavioural half of S1, isolated so it cannot contaminate it. A
    // session ENDED (not rotated) that refreshes is a device waking up after
    // being signed out, not a replay of a stolen token (F-013). It is refused;
    // the session that ended it must not be signed out by it. A replay of a
    // ROTATED token still takes the chain: refresh.test.ts S3.
    const user = await asUser(app);
    const mine = await session(user.id);
    const other = await session(user.id);
    await revokeOthers(mine.cookie);

    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${other.refresh}` },
    });
    expect(replay.statusCode).toBe(401);
    const mineRow = await prisma.refreshToken.findUniqueOrThrow({ where: { id: mine.id } });
    expect(mineRow.revokedAt, "the session that ended the other one is still live").toBeNull();
  });

  it("S2 200 — a DIFFERENT input: the only session, so nothing to revoke", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    const res = await revokeOthers(mine.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ revoked: 0 });
    const stillWorks = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${mine.refresh}` },
    });
    expect(stillWorks.statusCode).toBe(200);
  });

  it("S3 🔴 200 — the access token alone keeps its own session (#1298)", async () => {
    // What a browser sends here. Read from the refresh cookie, "the current
    // one" was nobody, and the session that asked was ended with the rest.
    const user = await asUser(app);
    const a = await session(user.id);
    const b = await session(user.id);

    const res = await revokeOthers(`access_token=${a.access}`);
    expect(res.json()).toMatchObject({ revoked: 1 });
    const rotate = (refresh: string) =>
      app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${refresh}` },
      });
    // The kept one first: presenting a revoked refresh token is treated as a
    // theft and ends the account's sessions, which would hide what was kept.
    expect((await rotate(a.refresh)).statusCode).toBe(200);
    expect((await rotate(b.refresh)).statusCode).toBe(401);
  });

  it("S3a 🔴 200 — a token that names no session revokes EVERYTHING", async () => {
    // Documented as the safe direction: without a current session to keep, "log
    // out everywhere" is the answer that cannot leave an attacker's session
    // alive. Asserted because the alternative — keeping an arbitrary one — is
    // the failure it is defending against.
    const user = await asUser(app);
    const a = await session(user.id);
    const b = await session(user.id);

    const res = await revokeOthers(user.cookie);
    expect(res.json()).toMatchObject({ revoked: 2 });
    for (const other of [a, b]) {
      const rotate = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: `refresh_token=${other.refresh}` },
      });
      expect(rotate.statusCode).toBe(401);
    }
  });

  it("S4 401 — no credentials", async () => {
    expectError(await revokeOthers(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 🔴 200 — it never reaches another account (AC3)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const mine = await session(alice.id);
    await session(alice.id);
    const bobs = await session(bob.id);

    expect((await revokeOthers(mine.cookie)).json()).toMatchObject({ revoked: 1 });
    expect(
      (await prisma.refreshToken.findUniqueOrThrow({ where: { id: bobs.id } })).revokedAt,
    ).toBeNull();
  });

  it("S6 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    const mine = await session(user.id);
    await session(user.id);
    expectNoPii((await revokeOthers(mine.cookie)).json());
  });
});
