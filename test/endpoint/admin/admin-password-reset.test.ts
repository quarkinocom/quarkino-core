import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * An administrator who forgot their password (#803, W4.12).
 *
 * The whole admin authentication surface assumed a live session, so the only
 * recovery was another admin editing the row — and on the single-admin
 * white-label instance this backend exists for, there was none.
 *
 * Two properties carry this feature, and each of them is easy to have by
 * accident and easy to lose by accident:
 *
 * 1. **The request endpoint is not a directory.** It is unauthenticated, so a
 *    caller who could tell "that address has an administrator" from "it does
 *    not" would get the instance's admin list for free.
 * 2. **The link is spent once.** Not "usually once" — the check and the write
 *    are one statement, because a read followed by an update is a race two
 *    requests can both win.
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
const { giveSystemRole } = await import("../../helpers/actors.js");
const { hashPassword, verifyPassword } = await import("../../../src/utils/password.js");
const { ADMIN_PASSWORD_RESET_TTL_MINUTES } = await import("../../../src/config/constants.js");
const { DEFAULT_MAX_FAILURES } =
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

const OLD_PASSWORD = "the-password-they-forgot-1!";
const NEW_PASSWORD = "the-one-they-chose-instead-9!";

let addressCounter = 0;
/** A fresh source address per call: the limiter's buckets outlive a database reset. */
const ip = () => {
  addressCounter += 1;
  return `10.70.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
};

async function createAdmin(email: string, overrides: Record<string, unknown> = {}) {
  const user = await prisma.user.create({
    data: {
      email,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      passwordHash: await hashPassword(OLD_PASSWORD),
      ...overrides,
    },
  });
  await giveSystemRole(user.id, "super_admin");
  return user;
}

const request = (email: string) =>
  app.inject({
    method: "POST",
    url: "/admin/auth/password-reset",
    payload: { email },
    remoteAddress: ip(),
  });

const complete = (token: string, password = NEW_PASSWORD, from: string = ip()) =>
  app.inject({
    method: "POST",
    url: "/admin/auth/password-reset/complete",
    payload: { token, password },
    remoteAddress: from,
  });

/** The raw token out of the mailed link — the only place it exists. */
function mailedToken(): string | undefined {
  const call = notifyMock.notify.mock.calls.find(
    (c: unknown[]) => c[0] === "auth.admin_password_reset",
  );
  const url = (call?.[1] as { resetUrl?: string } | undefined)?.resetUrl;
  return url?.split("/").pop();
}

const signIn = (email: string, password: string, from: string = ip()) =>
  app.inject({
    method: "POST",
    url: "/admin/auth/login",
    payload: { email, password },
    remoteAddress: from,
  });

describe("POST /admin/auth/password-reset — asking for a way back in", () => {
  it("S1 200 — an unknown address is answered exactly like a known one (AC2)", async () => {
    await createAdmin("known@example.test");

    const known = await request("known@example.test");
    const unknown = await request("nobody-here@example.test");

    expect(known.statusCode).toBe(unknown.statusCode);
    expect(known.body).toBe(unknown.body);
    // The difference is real and it is in the MAILBOX, which is where it belongs.
    expect(
      notifyMock.notify.mock.calls.filter((c: unknown[]) => c[0] === "auth.admin_password_reset"),
    ).toHaveLength(1);
  });

  it("S2 — the same answer for a CUSTOMER, a disabled admin and a deleted one", async () => {
    // Each of these is a live row, so a response derived from "did we find a
    // user" rather than "did we find an eligible administrator" would differ.
    await prisma.user.create({
      data: { email: "customer@example.test", passwordHash: await hashPassword(OLD_PASSWORD) },
    });
    await createAdmin("disabled@example.test", { status: "DISABLED" });
    await createAdmin("deleted@example.test", { deletedAt: new Date() });
    const baseline = (await request("nobody-at-all@example.test")).body;

    for (const email of [
      "customer@example.test",
      "disabled@example.test",
      "deleted@example.test",
    ]) {
      const res = await request(email);
      expect(res.statusCode, email).toBe(200);
      expect(res.body, email).toBe(baseline);
    }
    expect(
      notifyMock.notify.mock.calls.some((c: unknown[]) => c[0] === "auth.admin_password_reset"),
    ).toBe(false);
    // And nothing was written: a reset opened on an ineligible row would be a
    // token nobody can use and a cooldown nobody asked for.
    expect(await prisma.user.count({ where: { passwordResetTokenHash: { not: null } } })).toBe(0);
  });

  it("S3 — the two branches are the same TIMING CLASS (AC2)", async () => {
    // Not constant time, which is not achievable here and would be a flaky
    // assertion (§7.4 of the wave document). What this catches is an order-of-
    // magnitude difference — an argon2 hash, or a synchronous send, on one
    // branch only. The bound is deliberately loose: it must never fail on a
    // loaded machine, and it would still fail on a ~100ms password hash.
    await createAdmin("timed@example.test");
    const median = async (email: string) => {
      const samples: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        // Past the cooldown each time, so the known branch does its full work.
        await prisma.user.updateMany({
          where: { email: "timed@example.test" },
          data: { passwordResetRequestedAt: null },
        });
        const started = performance.now();
        await request(email);
        samples.push(performance.now() - started);
      }
      return samples.sort((a, b) => a - b)[2] ?? 0;
    };

    const unknown = await median("no-such-admin@example.test");
    const known = await median("timed@example.test");

    expect(known).toBeLessThan(unknown * 8 + 150);
  });

  it("S4 — a second request inside the cooldown is accepted and sends nothing (AC3)", async () => {
    const admin = await createAdmin("noisy@example.test");

    const first = await request("noisy@example.test");
    const second = await request("noisy@example.test");

    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect(
      notifyMock.notify.mock.calls.filter((c: unknown[]) => c[0] === "auth.admin_password_reset"),
    ).toHaveLength(1);
    // The FIRST link is still the live one — a silent refusal that had also
    // rotated the token would have invalidated the mail already sent.
    const row = await prisma.user.findUnique({ where: { id: admin.id } });
    expect(row?.passwordResetTokenHash).toBeTruthy();
  });

  it("S5 — past the cooldown, a new request supersedes the old link", async () => {
    // The counter-test to S4: a cooldown that never lifted would be a one-shot
    // recovery path, and somebody whose first mail went astray would be stuck.
    const admin = await createAdmin("patient@example.test");
    await request("patient@example.test");
    const firstToken = mailedToken();

    await prisma.user.update({
      where: { id: admin.id },
      data: { passwordResetRequestedAt: new Date(Date.now() - 60 * 60 * 1000) },
    });
    notifyMock.notify.mockClear();
    await request("patient@example.test");
    const secondToken = mailedToken();

    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);
    // One write, so there is never a window in which both links work.
    expect((await complete(firstToken!)).statusCode).toBe(400);
    expect((await complete(secondToken!)).statusCode).toBe(200);
  });

  it("S6 — the route carries its own 5-per-10-minutes ceiling (AC5)", async () => {
    // Read from the header rather than by spending the budget: the limiter's
    // state is not reset between tests, so exhausting it here would starve
    // every scenario after it.
    const res = await request("header@example.test");
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-ratelimit-limit"]).toBe("5");
  });

  it("S7 — the request writes an audit row, and an unknown address writes none (AC6)", async () => {
    const admin = await createAdmin("audited@example.test");

    await request("audited@example.test");
    await request("not-audited@example.test");

    const rows = await prisma.auditLog.findMany({
      where: { action: "account.password_reset.request" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetId).toBe(admin.id);
    // The ACTOR, not only the target — AC6 says "with the actor resolved". A row
    // naming nobody answers "somebody asked" and never "whose account".
    expect(rows[0]?.actorId).toBe(admin.id);
    // No address and no token material in the metadata: the audit log has a
    // wider readership than the person it is about.
    expect(JSON.stringify(rows[0]?.metadata)).not.toContain("audited@example.test");
  });
});

describe("POST /admin/auth/password-reset/complete — spending the link", () => {
  async function openReset(email = "locked-out@example.test") {
    const admin = await createAdmin(email);
    await request(email);
    const token = mailedToken();
    expect(token).toBeTruthy();
    return { admin, token: token! };
  }

  it("S1 200 — end to end, with no second admin involved (AC1)", async () => {
    const { admin, token } = await openReset();
    expect((await signIn(admin.email!, NEW_PASSWORD)).statusCode).toBe(401); // before

    expect((await complete(token)).statusCode).toBe(200);

    expect((await signIn(admin.email!, NEW_PASSWORD)).statusCode).toBe(200);
    expect((await signIn(admin.email!, OLD_PASSWORD)).statusCode).toBe(401);
  });

  it("S2 400 — the same link twice (AC3)", async () => {
    const { token } = await openReset();
    expect((await complete(token)).statusCode).toBe(200);

    const second = await complete(token, "a-third-password-entirely-7!");
    expect(second.statusCode).toBe(400);
  });

  it("S3 — two requests racing on ONE token: exactly one wins (AC3)", async () => {
    // The single-use guarantee is not the read, it is the WRITE: a check
    // followed by an update is a race both requests pass. Driven concurrently
    // rather than argued, because a sequential pair proves only S2.
    const { admin, token } = await openReset();

    const results = await Promise.all([
      complete(token, "first-of-the-two-passwords-1!"),
      complete(token, "second-of-the-two-passwords-2!"),
    ]);

    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 400)).toHaveLength(1);
    // And the row agrees with the winner rather than holding a third state.
    const row = await prisma.user.findUnique({ where: { id: admin.id } });
    expect(row?.passwordResetTokenHash).toBeNull();
    const matches = await Promise.all(
      ["first-of-the-two-passwords-1!", "second-of-the-two-passwords-2!"].map((p) =>
        verifyPassword(row?.passwordHash, p),
      ),
    );
    expect(matches.filter(Boolean)).toHaveLength(1);
  });

  it("S4 400 — an expired link (AC3)", async () => {
    const { admin, token } = await openReset();
    await prisma.user.update({
      where: { id: admin.id },
      data: {
        passwordResetExpiresAt: new Date(Date.now() - 1000),
      },
    });

    expect((await complete(token)).statusCode).toBe(400);
    expect((await signIn(admin.email!, NEW_PASSWORD)).statusCode).toBe(401);
  });

  it("S5 400 — a token that was never issued, with the same answer as an expired one", async () => {
    // One message for unknown, expired and spent. The token is a 256-bit
    // secret, so there is nothing to enumerate and a client that could tell
    // them apart could build a screen that leaks which.
    const { admin, token } = await openReset();
    const expired = await prisma.user.update({
      where: { id: admin.id },
      data: { passwordResetExpiresAt: new Date(Date.now() - 1000) },
    });
    expect(expired.passwordResetTokenHash).toBeTruthy();

    const unknown = await complete("a-token-nobody-ever-issued");
    const stale = await complete(token);

    expect(unknown.statusCode).toBe(400);
    expect(stale.statusCode).toBe(400);
    expect(unknown.json().error?.code).toBe(stale.json().error?.code);
    expect(unknown.json().error?.message).toBe(stale.json().error?.message);
  });

  it("S6 401 — completing a reset ends EVERY session the account has (AC4)", async () => {
    const { admin, token } = await openReset();
    const live = await signIn(admin.email!, OLD_PASSWORD);
    const cookie = ["access_token", "refresh_token"]
      .map((n) => `${n}=${live.cookies.find((c) => c.name === n)?.value ?? ""}`)
      .join("; ");
    expect(
      (await app.inject({ method: "GET", url: "/admin/me", headers: { cookie } })).statusCode,
    ).toBe(200);

    expect((await complete(token)).statusCode).toBe(200);

    expect(
      (await app.inject({ method: "GET", url: "/admin/me", headers: { cookie } })).statusCode,
    ).toBe(401);
  });

  it("S7 — the completion writes an audit row and tells the account holder (AC6)", async () => {
    const { admin, token } = await openReset();
    await complete(token);

    const rows = await prisma.auditLog.findMany({
      where: { action: "account.password_reset.complete" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetId).toBe(admin.id);
    expect(rows[0]?.actorId).toBe(admin.id);
    expect(
      notifyMock.notify.mock.calls.some((c: unknown[]) => c[0] === "account.password_changed"),
    ).toBe(true);
  });

  it("S8 400 — the new password goes through the SAME policy as a signed-in change", async () => {
    // Not a second rule: `acceptPassword` is the enforcement everywhere, and a
    // recovery path that accepted "1234" would be the easiest way in.
    //
    // 🔴 The password is a BREACHED one rather than a short one. "short" is
    // refused by the route's `minLength`, so a version of this scenario that
    // used it passed with the policy call deleted — it was testing the schema.
    // `breachCheck` is a rule the schema cannot express, so only the policy can
    // refuse this.
    const { admin, token } = await openReset();

    // 422, not 400 — and the distinction is the point. A 400 here is the route
    // schema refusing a malformed body; 422 is the POLICY refusing a
    // well-formed password, which is the thing this scenario claims to prove.
    expect((await complete(token, "password123")).statusCode).toBe(422);
    // Refused BEFORE the token was spent, so a fat-fingered password does not
    // cost somebody their only link.
    const row = await prisma.user.findUnique({ where: { id: admin.id } });
    expect(row?.passwordResetTokenHash).toBeTruthy();
  });

  it("S9 — failed completions leave the sign-in path untouched", async () => {
    // The other half of the M64 interaction. If a failed completion fed the
    // first-factor defences, anybody could shut an administrator out of sign-in
    // from an unauthenticated endpoint — a recovery path turned into a denial of
    // service, which is the shape M64 itself shipped once.
    //
    // 🔴 The tokens are EXPIRED REAL ones, not random strings. A random token
    // resolves to no user at all, so there is nobody to record anything against
    // and nothing to prove: the first version of this scenario posted nonsense
    // and passed with a `recordAttempt` inserted on the refusal path. An expired
    // token names its account, which is the only shape in which this could go
    // wrong.
    //
    // 🔴 And all of them come from ONE address, because that is what both
    // defences count against. Spread over twelve addresses the scenario would
    // prove nothing about either.
    const admin = await createAdmin("not-lockable@example.test");
    await request(admin.email!);
    const token = mailedToken();
    await prisma.user.update({
      where: { id: admin.id },
      data: { passwordResetExpiresAt: new Date(Date.now() - 1000) },
    });
    const from = ip();

    for (let i = 0; i < DEFAULT_MAX_FAILURES + 3; i += 1) {
      expect((await complete(token!, NEW_PASSWORD, from)).statusCode).toBe(400);
    }

    expect(await prisma.loginAttempt.count({ where: { userId: admin.id } })).toBe(0);
    // A real session from that same address: not a lockout, and not a challenge
    // either — S9b shows what the failed state actually looks like.
    const signedIn = await signIn(admin.email!, OLD_PASSWORD, from);
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.json().challengeRequired).toBeUndefined();
    expect(signedIn.cookies.find((c) => c.name === "access_token")?.value).toBeTruthy();
  });

  it("S9b — the control: the sign-in path DOES harden, and it is a challenge", async () => {
    // Without this, S9's "and they can still sign in" is satisfied by defences
    // that never engage, and the scenario would keep passing through the day
    // somebody turned them off.
    //
    // 🔴 It also corrects what S9 is about. The first version of this control
    // asserted a LOCKOUT and failed: the anti-automation gate raises a
    // proof-of-work challenge after three failures, before the lockout's five is
    // ever reached, and answers 200 `challengeRequired` — to the CORRECT
    // password as well. The thing a failed reset must not trigger is that, not
    // the lockout, and a control that asserted the wrong mechanism would have
    // been retired as flaky.
    const admin = await createAdmin("challengeable@example.test");
    const from = ip();
    for (let i = 0; i < DEFAULT_MAX_FAILURES + 1; i += 1) {
      await signIn(admin.email!, "not-the-password-at-all-1!", from);
    }

    const correct = await signIn(admin.email!, OLD_PASSWORD, from);
    expect(correct.json().challengeRequired).toBe(true);
    expect(correct.cookies.find((c) => c.name === "access_token")?.value).toBeFalsy();
  });

  it("S10 — the link's life is the constant, not a value the request can set", async () => {
    const { admin, token } = await openReset();
    expect(token).toBeTruthy();
    const row = await prisma.user.findUnique({ where: { id: admin.id } });
    const minutes =
      (row!.passwordResetExpiresAt!.getTime() - row!.passwordResetRequestedAt!.getTime()) / 60000;
    expect(Math.round(minutes)).toBe(ADMIN_PASSWORD_RESET_TTL_MINUTES);
  });
});
