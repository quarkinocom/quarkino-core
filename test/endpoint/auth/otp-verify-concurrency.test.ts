import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * One code, many presentations at once (#1018).
 *
 * `otp-verify.test.ts` S6 already proves a consumed code cannot be replayed —
 * and that test **passes against this defect**, which is the whole reason this
 * file exists. Single-use is enforced by a `consumedAt` filter on a read that
 * happens well before the write, so "used it, then used it again" is refused
 * and "used it twice at the same moment" is not:
 *
 *     verifyOtp()            findActiveOtpToken → check hash → return id   (no write)
 *     verifyOtpAndLogin()    ... find or create the user ...
 *                            consumeOtpToken(id, userId)                   (unconditional)
 *
 * Nothing claims the token. Every request that gets its read in before the
 * first write lands passes the check, and each one mints a session.
 *
 * 🔴 TWO SIMULTANEOUS REQUESTS ARE NOT ENOUGH, and the issue asks for two.
 * Measured against a returning account: 2 → 1 session, 3 → 2, 4 → 3, 6 → 5,
 * 8 → 8. At n = 2 the second request's read lands after the first request's
 * write often enough to be flaky in-process — it reproduced three runs in a
 * row and then failed four of the next five. A reproduction written the way
 * the issue words it would therefore have reported the defect ABSENT about as
 * often as present, which is worse than no reproduction. So these use eight,
 * and assert "more than one" rather than a number: the count is a property of
 * the machine, the claim is not.
 *
 * ✅ FIXED in wave 3 (W3.7). `consumeOtpToken` puts `consumedAt: null` in its
 * WHERE and returns whether it won; `verifyOtpAndLogin` throws the ordinary
 * `InvalidOtpError` when it did not. R1 and R2 are the same races inverted —
 * they asserted the defect AS IT WAS, went red on the repair, and name it in
 * their messages. R5 was written out and skipped as the acceptance test for
 * exactly this commit, and is now running.
 *
 * R3 and R4 are unchanged and are the reason the inversion is trustworthy: R3
 * passes against the defect (so a suite containing only its shape reports
 * single-use as enforced), and R4 says the attempt counter is not what stopped
 * anything.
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
const { prisma, resetDatabase } = await import("../../helpers/db.js");

describe("POST /auth/otp/verify — one code, presented more than once at a time (#1018)", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  /** A fresh source address per scenario: the route allows 10 per 10 minutes per IP. */
  const ip = () => `10.98.0.${++ipCounter}`;

  const lastCode = (): string | undefined =>
    (
      mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as
        { code?: string } | undefined
    )?.code;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  /** Ask for a code and read it out of the notification the service sent. */
  async function requestCode(email: string, address: string): Promise<string> {
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
      remoteAddress: address,
    });
    const code = lastCode();
    expect(code, "the fixture must have a real code to present").toBeTruthy();
    return code!;
  }

  const verify = (email: string, code: string, address: string) =>
    app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code },
      remoteAddress: address,
    });

  const sessionsFor = async (email: string): Promise<number> => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return prisma.refreshToken.count({ where: { userId: user.id } });
  };

  const hasSessionCookie = (res: Awaited<ReturnType<typeof app.inject>>): boolean =>
    res.cookies.some((c) => c.name === "access_token" && Boolean(c.value));

  it("R1 — eight simultaneous verifies of a BRAND-NEW account mint exactly one session", async () => {
    const email = "race-new@b.com";
    const address = ip();
    const code = await requestCode(email, address);

    const answers = await Promise.all(
      Array.from({ length: 8 }, () => verify(email, code, address)),
    );
    const winners = answers.filter((r) => r.statusCode === 200);

    // One six-digit code, one session. This asserted `toBeGreaterThan(1)` and
    // measured between 2 and 8.
    expect(
      winners.length,
      `${winners.length} of 8 simultaneous presentations of ONE code were accepted (#1018)`,
    ).toBe(1);
    expect(hasSessionCookie(winners[0]!), "the winner is a real session, not just a 200").toBe(
      true,
    );

    // One account — the unique index on User.email does its job, and the
    // comment in `verifyOtpAndLogin` that reasons about exactly this race for
    // the USER row sits three lines above the token write that has no such
    // reasoning.
    expect(await prisma.user.count({ where: { email } })).toBe(1);
    expect(await sessionsFor(email), "every winner minted its own session").toBe(winners.length);

    // And the token looks perfectly consumed afterwards. Nothing in the data
    // says it was spent more than once, which is why this needed a measurement
    // rather than a log review.
    const tokens = await prisma.otpToken.findMany({});
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.consumedAt).not.toBeNull();
  });

  it("R2 — eight simultaneous verifies of a RETURNING account mint exactly one session", async () => {
    const email = "race-returning@b.com";
    await prisma.user.create({ data: { email } });
    const address = ip();
    const code = await requestCode(email, address);

    const answers = await Promise.all(
      Array.from({ length: 8 }, () => verify(email, code, address)),
    );
    const winners = answers.filter((r) => r.statusCode === 200);

    // The returning account was the worse half: it measured EIGHT of eight,
    // because there is no `createUser` step to stagger the reads. Now the bound
    // is the code's single-use rule, which is what it was always supposed to be.
    expect(
      winners.length,
      `${winners.length} of 8 simultaneous presentations of ONE code were accepted (#1018)`,
    ).toBe(1);
    expect(hasSessionCookie(winners[0]!)).toBe(true);
    expect(await sessionsFor(email), "every winner minted its own session").toBe(winners.length);
  });

  it("R3 — the SAME eight, issued one after another, mint exactly one", async () => {
    // The control, and the reason R2 is not just "a code is reusable". Same
    // account shape, same eight presentations, same code — only the timing
    // differs, and the answer changes completely.
    //
    // 🔴 This is also the test that must NOT be the one written for #1018: it
    // passes against the defect, and a suite containing only this shape reports
    // single-use as enforced.
    const email = "race-sequential@b.com";
    await prisma.user.create({ data: { email } });
    const address = ip();
    const code = await requestCode(email, address);

    const codes: number[] = [];
    for (let i = 0; i < 8; i += 1) codes.push((await verify(email, code, address)).statusCode);

    expect(codes[0]).toBe(200);
    expect(
      codes.slice(1).every((c) => c === 400),
      JSON.stringify(codes),
    ).toBe(true);
    expect(await sessionsFor(email)).toBe(1);
  });

  it("R4 — a concurrent valid presentation is not counted as an attempt", async () => {
    // `OTP_MAX_VERIFY_ATTEMPTS` is not a backstop here: `incrementOtpAttempts`
    // runs only on an INVALID code, so eight accepted presentations of one code
    // leave the counter where it started. Asserted so that a future fix which
    // leans on the attempt counter is visibly not a fix.
    const email = "race-attempts@b.com";
    await prisma.user.create({ data: { email } });
    const address = ip();
    const code = await requestCode(email, address);

    await Promise.all(Array.from({ length: 8 }, () => verify(email, code, address)));

    const tokens = await prisma.otpToken.findMany({});
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.attempts).toBe(0);
  });

  it("R5 — one winner, and the loser gets the ordinary refusal", async () => {
    // The acceptance test for the fix, written before it and skipped. The loser
    // must get the same answer a wrong code gets — not a 409, not a 500, and
    // not a session: a distinct status here would tell an attacker that the
    // code was RIGHT and somebody else was faster, which is a different fact
    // from "wrong code" and not one this endpoint should be willing to share.
    const email = "race-fixed@b.com";
    const address = ip();
    const code = await requestCode(email, address);

    const answers = await Promise.all(
      Array.from({ length: 8 }, () => verify(email, code, address)),
    );
    const winners = answers.filter((r) => r.statusCode === 200);
    const losers = answers.filter((r) => r.statusCode !== 200);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(7);
    for (const loser of losers) {
      expect(loser.statusCode).toBe(400);
      expect(loser.json().error.code).toBe("OTP_INVALID");
      expect(hasSessionCookie(loser)).toBe(false);
    }
    expect(await sessionsFor(email)).toBe(1);
  });
});
