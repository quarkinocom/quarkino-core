import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/otp/verify  (tier 2, public → sets a session).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_otp_verify.md
 * Depends on: POST /auth/otp/request (needs a live code).
 * 2FA fork (a 2FA-enrolled account gets a challengeToken instead of cookies) is
 * covered by test/integration/two-step-login.test.ts.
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
const { expectNoPii } = await import("../../helpers/contract.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../../src/lib/security/totp.js");

describe("POST /auth/otp/verify", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.21.0.${++ipCounter}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;
  const lastCode = () =>
    (
      mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as
        { code?: string } | undefined
    )?.code;

  async function requestCode(email: string, address: string) {
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
      remoteAddress: address,
    });
    return lastCode();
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

  it("S1 200 — first verify creates the user, sets both cookies, sends welcome", async () => {
    const address = ip();
    const code = await requestCode("new@b.com", address);
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "new@b.com", code },
      remoteAddress: address,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ isNewUser: true, user: { email: "new@b.com" } });
    expect(cookie(res, "access_token")).toBeTruthy();
    expect(cookie(res, "refresh_token")).toBeTruthy();
    expect(await prisma.user.count()).toBe(1);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "account.welcome",
      expect.anything(),
      expect.objectContaining({ user: "new@b.com" }),
    );
  });

  it("S2 200 round-trip — the returned session actually authenticates GET /auth/me", async () => {
    const address = ip();
    const code = await requestCode("rt@b.com", address);
    const login = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "rt@b.com", code },
      remoteAddress: address,
    });
    const at = cookie(login, "access_token")!;
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${at}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: "rt@b.com" });
  });

  it("S3 200 — a returning user verifies with isNewUser false, no second welcome", async () => {
    const email = "return@b.com";
    // First login creates the account.
    const a1 = ip();
    await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code: await requestCode(email, a1) },
      remoteAddress: a1,
    });
    vi.clearAllMocks();
    // Second login.
    const a2 = ip();
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email, code: await requestCode(email, a2) },
      remoteAddress: a2,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().isNewUser).toBe(false);
    expect(mockNotify.notify.mock.calls.some((c) => c[0] === "account.welcome")).toBe(false);
  });

  it("S4 400 — a wrong code is rejected and starts no session", async () => {
    const address = ip();
    await requestCode("bad@b.com", address);
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "bad@b.com", code: "000000" },
      remoteAddress: address,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBeTruthy();
    expect(cookie(res, "access_token")).toBeFalsy();
  });

  it("S6 🔴 a consumed code is single-use — replaying it issues no second session", async () => {
    const address = ip();
    const code = await requestCode("replay@b.com", address);
    const first = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "replay@b.com", code },
      remoteAddress: address,
    });
    expect(first.statusCode).toBe(200);

    // The same six digits, a second time. Single-use is enforced by the
    // `consumedAt` filter on the lookup, so the replay finds no active token at
    // all rather than a matching one it declines.
    const replay = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "replay@b.com", code },
      remoteAddress: address,
    });
    expect(replay.statusCode).toBe(400);
    expect(cookie(replay, "access_token")).toBeFalsy();
    expect(cookie(replay, "refresh_token")).toBeFalsy();

    // A refusal that still minted a session would be the whole failure. One
    // login, one refresh-token row.
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "replay@b.com" } });
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S7 🔴 an expired code is refused even though it was never used", async () => {
    const address = ip();
    const code = await requestCode("expired@b.com", address);
    // Age the row past OTP_EXPIRY_MINUTES rather than waiting ten minutes. The
    // column is what the lookup filters on, so moving it is the real condition
    // and not a simulation of one.
    await prisma.otpToken.updateMany({
      where: { email: "expired@b.com" },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "expired@b.com", code },
      remoteAddress: address,
    });
    expect(res.statusCode).toBe(400);
    expect(cookie(res, "access_token")).toBeFalsy();
    expect(await prisma.user.count()).toBe(0);
  });

  it("S8 🔴 one account's code cannot sign another account in", async () => {
    const a = ip();
    const codeForAlice = await requestCode("alice@b.com", a);
    const b = ip();
    await requestCode("bob@b.com", b);

    // Alice's live code, submitted against Bob's address.
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "bob@b.com", code: codeForAlice },
      remoteAddress: b,
    });
    expect(res.statusCode).toBe(400);
    expect(cookie(res, "access_token")).toBeFalsy();
    // And nobody was created under either address by the attempt.
    expect(await prisma.user.count()).toBe(0);
    // Alice's own code is still hers and still works.
    const hers = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "alice@b.com", code: codeForAlice },
      remoteAddress: a,
    });
    expect(hers.statusCode).toBe(200);
  });

  it("S9 200 — a 2FA-enrolled account is challenged rather than signed in", async () => {
    await prisma.user.create({
      data: {
        email: "2fa@b.com",
        role: "CUSTOMER",
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    const address = ip();
    const code = await requestCode("2fa@b.com", address);
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "2fa@b.com", code },
      remoteAddress: address,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { twoFactorRequired?: boolean; challengeToken?: string };
    expect(body.twoFactorRequired).toBe(true);
    expect(body.challengeToken).toBeTruthy();
    expect(cookie(res, "access_token"), "step one is not a sign-in").toBeFalsy();

    // The code was still SPENT. A challenge that left the code live would let
    // the first factor be replayed while the second one is being guessed.
    const token = await prisma.otpToken.findFirstOrThrow({ where: { email: "2fa@b.com" } });
    expect(token.consumedAt, "the first factor is spent even when step two follows").not.toBeNull();
  });

  it("S10 400 — a wrong code says the same thing whether or not the address has an account", async () => {
    // The property AC5 asks for. Both addresses are put in the SAME code state
    // — a live code, then a wrong guess — and differ only in whether a User row
    // exists. That is the comparison that isolates account existence; comparing
    // an address that requested a code against one that did not would vary two
    // things at once and prove nothing about either.
    await prisma.user.create({ data: { email: "has-account@b.com", role: "CUSTOMER" } });

    const withAccount = ip();
    await requestCode("has-account@b.com", withAccount);
    const known = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "has-account@b.com", code: "000000" },
      remoteAddress: withAccount,
    });

    const withoutAccount = ip();
    await requestCode("no-account@b.com", withoutAccount);
    const stranger = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "no-account@b.com", code: "000000" },
      remoteAddress: withoutAccount,
    });

    expect(known.statusCode).toBe(stranger.statusCode);
    expect(known.body, "the refusal must not say which address holds an account").toBe(
      stranger.body,
    );
  });

  it("S10b 400 — 'no code was asked for' and 'wrong code' are one refusal (#836)", async () => {
    // 🔴 INVERTED. This test used to assert the opposite, and said so: "the two
    // failures do not read alike, and the difference reports whether a sign-in
    // is currently in flight for an address. Asserted rather than wished away,
    // so the day the messages are unified this test is the thing that says so."
    // This is that day.
    //
    // It was never an account oracle — S10 above still proves account existence
    // is invisible here — but "somebody is signing in right now" is a fact
    // about a person, available unauthenticated to anybody who knows their
    // address, and it is what times a phishing message to land while they are
    // already expecting a code.
    const asked = ip();
    await requestCode("in-flight@b.com", asked);
    const wrongCode = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "in-flight@b.com", code: "000000" },
      remoteAddress: asked,
    });
    const neverAsked = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "quiet@b.com", code: "000000" },
      remoteAddress: ip(),
    });

    expect(wrongCode.statusCode).toBe(neverAsked.statusCode);
    // Byte-identical, not merely "the same code with different words" — which
    // is what it was, and which is the whole of the signal.
    expect(wrongCode.body).toBe(neverAsked.body);

    // The premise: the code path REACHED is the no-active-code one. Without
    // this, deleting `requestCode` above would make the assertion pass by
    // putting both addresses in the same state for the wrong reason.
    expect(await prisma.otpToken.count({ where: { email: "in-flight@b.com" } })).toBe(1);
    expect(await prisma.otpToken.count({ where: { email: "quiet@b.com" } })).toBe(0);
  });

  it("S10c 400 — and the correct code still works, so S10b is not a broken route", async () => {
    // The other half of an indistinguishability claim: two refusals that match
    // because NOTHING succeeds would satisfy S10b and mean nothing.
    const address = ip();
    const code = await requestCode("still-works@b.com", address);
    const ok = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "still-works@b.com", code },
      remoteAddress: address,
    });
    expect(ok.statusCode).toBe(200);
  });

  it("S11 200 — the body carries no credential material", async () => {
    const address = ip();
    const code = await requestCode("pii@b.com", address);
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "pii@b.com", code },
      remoteAddress: address,
    });
    expectNoPii(res.json());
  });

  // 🔴 SKIPPED — #835. See google.test.ts S8: the same missing eligibility check.
  it("S12 a deactivated account cannot sign in (#835)", async () => {
    await prisma.user.create({
      data: { email: "banned@b.com", role: "CUSTOMER", status: "DISABLED" },
    });
    const address = ip();
    const code = await requestCode("banned@b.com", address);
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "banned@b.com", code },
      remoteAddress: address,
    });
    expect(res.statusCode, "a disabled account must not be let in").not.toBe(200);
    expect(cookie(res, "access_token")).toBeFalsy();

    // 🔴 The code is SPENT by the refused attempt (#835). The eligibility test
    // sits AFTER `consumeOtpToken` precisely so a refusal cannot leave a live
    // code behind for somebody to keep trying — asserted by replaying the same
    // code and getting the same refusal, not by reading a column.
    const replay = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "banned@b.com", code },
      remoteAddress: address,
    });
    expect(replay.statusCode, "the refused attempt must still have spent the code").not.toBe(200);

    // And the refusal is the one a WRONG code gives. If a banned account
    // answered differently from a bad code, this endpoint would be an oracle
    // for which addresses are disabled.
    //
    // 🔴 The comparison is against a LIVE code with wrong digits on a healthy
    // account, and the first version of this control got it wrong in a way worth
    // recording: it re-posted bad digits for the banned address, which by then
    // had no live code — so it compared "wrong digits" against "no active code"
    // and failed on the difference between those two, which is #836 and a
    // different defect entirely. A control has to put both sides in the same
    // state or it measures the state, not the thing.
    await prisma.user.create({ data: { email: "healthy@b.com", role: "CUSTOMER" } });
    const otherAddress = ip();
    await requestCode("healthy@b.com", otherAddress);
    const wrong = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "healthy@b.com", code: "000000" },
      remoteAddress: otherAddress,
    });
    expect(res.statusCode).toBe(wrong.statusCode);
    expect(res.json()).toEqual(wrong.json());

    // The positive control: identical answers prove nothing unless something
    // makes them differ. A correct code on the healthy account must not look
    // like either refusal.
    const good = await requestCode("healthy@b.com", otherAddress);
    const ok = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "healthy@b.com", code: good },
      remoteAddress: otherAddress,
    });
    expect(ok.statusCode).toBe(200);
  });

  // The tombstone half: a GDPR-erased row was served back as a profile to
  // whoever held the mailbox. Repaired in W4.3.
  it("S13 a soft-deleted account cannot be signed back into (#835)", async () => {
    await prisma.user.create({
      data: { email: "erased@b.com", role: "CUSTOMER", deletedAt: new Date() },
    });
    const address = ip();
    const code = await requestCode("erased@b.com", address);
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "erased@b.com", code },
      remoteAddress: address,
    });
    expect(res.statusCode, "a tombstone must not be served back as a session").not.toBe(200);
    expect(cookie(res, "access_token")).toBeFalsy();
  });

  it("S5 400 — a missing code → REQUEST_VALIDATION field detail", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "x@b.com" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("REQUEST_VALIDATION");
    expect(res.json().error.details.fields).toBeTruthy();
  });
});
