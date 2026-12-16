import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The two-phase email change (M34 T34.6b).
 *
 * Every assertion here is a way of saying the same thing: until the link is
 * followed, NOTHING has moved. The address on the account, the address that
 * signs you in, and the address that receives your messages are all still the
 * old one — which is what makes a mistyped address survivable.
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
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { MAX_PATH_PARAM_LENGTH } = await import("../../../src/models/common.schemas.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const { AUTH_SETTINGS_GROUP, AUTH_METHODS_KEY } =
  await import("../../../src/services/settings/auth-settings.js");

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

/** A signed-in customer who has re-authenticated recently. */
async function steppedUpUser(overrides: Record<string, unknown> = {}) {
  const user = await asUser(app, overrides);
  const stepUp = await mintStepUpToken(app, user.id);
  return { ...user, stepped: `${user.cookie}; step_up=${stepUp.token}` };
}

let addressCounter = 0;
const freshAddress = () => {
  addressCounter += 1;
  return `10.11.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
};

const request = (cookie: string, email: string) =>
  app.inject({
    method: "POST",
    url: "/me/profile/email",
    headers: { cookie },
    payload: { email },
    remoteAddress: freshAddress(),
  });

const cancel = (cookie: string) =>
  app.inject({ method: "DELETE", url: "/me/profile/email", headers: { cookie } });

const profile = (cookie: string) =>
  app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });

const follow = (token: string) => app.inject({ method: "GET", url: `/auth/verify-email/${token}` });

/** The `notify()` calls for one event key, with their context and recipients. */
const sends = (eventKey: string) =>
  notifyMock.notify.mock.calls.filter((call) => call[0] === eventKey);

/** The raw token from the link the NEW address was sent. */
const confirmToken = (): string => {
  const [, context] = sends("account.email_change_confirm")[0]!;
  return String((context as { verifyUrl: string }).verifyUrl)
    .split("/")
    .pop()!;
};

/** The token row as stored, to prove what a request actually wrote. */
const rowOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

describe("nothing moves until the link is followed (AC1)", () => {
  it("keeps the current address authoritative while a change is pending", async () => {
    const user = await steppedUpUser();

    const res = await request(user.stepped, "new.address@example.com");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ pending: { email: "new.address@example.com" } });
    const row = await rowOf(user.id);
    // The account's address is untouched — this is the whole difference from
    // the path this replaces, which wrote the new address immediately.
    expect(row.email).toBe(user.email);
    expect(row.pendingEmail).toBe("new.address@example.com");
    const shown = profile(user.stepped);
    expect((await shown).json().profile).toMatchObject({
      email: user.email,
      pendingEmail: "new.address@example.com",
    });
  });

  it("still signs the account in with the CURRENT address", async () => {
    await prisma.setting.upsert({
      where: { key: AUTH_METHODS_KEY },
      update: { value: "otp,password" },
      create: {
        key: AUTH_METHODS_KEY,
        group: AUTH_SETTINGS_GROUP,
        label: AUTH_METHODS_KEY,
        type: "TEXT",
        value: "otp,password",
      },
    });
    const { hashPassword } = await import("../../../src/utils/password.js");
    const user = await steppedUpUser();
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword("a-perfectly-good-passphrase") },
    });
    await request(user.stepped, "new.address@example.com");

    const withOld = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: user.email, password: "a-perfectly-good-passphrase" },
      remoteAddress: freshAddress(),
    });
    const withPending = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: "new.address@example.com", password: "a-perfectly-good-passphrase" },
      remoteAddress: freshAddress(),
    });

    expect(withOld.statusCode).toBe(200);
    // A pending address is not an identifier. If it were, a typo would hand a
    // sign-in route to whoever owns the address that was typed.
    expect(withPending.statusCode).toBe(401);
  });

  it("normalises the requested address the same way every lookup does", async () => {
    const user = await steppedUpUser();

    await request(user.stepped, "  New.Address@Example.COM ");

    expect((await rowOf(user.id)).pendingEmail).toBe("new.address@example.com");
  });

  it("refuses a malformed address, and the caller's own current one", async () => {
    const user = await steppedUpUser();

    expect((await request(user.stepped, "not-an-address")).statusCode).toBe(422);
    expect((await request(user.stepped, user.email)).statusCode).toBe(422);
    expect((await rowOf(user.id)).pendingEmail).toBeNull();
  });
});

describe("a typo expires harmlessly (AC2)", () => {
  it("leaves the account fully usable and stops being pending once it lapses", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "mistyepd@example.com");

    // Time passes. Expiry is applied at READ time, so no sweep has to have run.
    await prisma.user.update({
      where: { id: user.id },
      data: { pendingEmailExpiresAt: new Date(Date.now() - 1000) },
    });

    const shown = (await profile(user.stepped)).json().profile;
    expect(shown.email).toBe(user.email);
    expect(shown.pendingEmail).toBeNull();
    // And the link is dead rather than merely hidden.
    const res = await follow(confirmToken());
    expect(res.headers.location).toContain("status=expired");
    expect((await rowOf(user.id)).email).toBe(user.email);
  });
});

describe("the swap is atomic, and only on verification (AC3)", () => {
  it("moves the address, marks it verified and clears the request in one go", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "new.address@example.com");

    const res = await follow(confirmToken());

    expect(res.headers.location).toContain("status=changed");
    const row = await rowOf(user.id);
    expect(row.email).toBe("new.address@example.com");
    // Verified, because following the link is exactly the proof verification
    // asks for — leaving it unverified would demand the same proof twice.
    expect(row.emailVerifiedAt).not.toBeNull();
    expect(row.pendingEmail).toBeNull();
    expect(row.pendingEmailTokenHash).toBeNull();
    expect(row.pendingEmailExpiresAt).toBeNull();
  });

  it("burns the link — a replay changes nothing", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "new.address@example.com");
    const token = confirmToken();
    await follow(token);

    const again = await follow(token);

    expect(again.headers.location).toContain("status=invalid");
    expect((await rowOf(user.id)).email).toBe("new.address@example.com");
  });

  it("clears a verification token issued for the address it just left", async () => {
    const user = await steppedUpUser();
    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationTokenHash: hashOpaqueToken("a-stale-verification-token"),
        emailVerificationExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    await request(user.stepped, "new.address@example.com");
    await follow(confirmToken());

    // That token was issued to confirm an address this account no longer has.
    // Left alive, it would mark the NEW address verified on the old one's say-so.
    const row = await rowOf(user.id);
    expect(row.emailVerificationTokenHash).toBeNull();
    expect((await follow("a-stale-verification-token")).headers.location).toContain(
      "status=invalid",
    );
  });
});

describe("a second request supersedes the first (AC4)", () => {
  it("kills the first link the moment the second is issued", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "first.try@example.com");
    const first = confirmToken();

    notifyMock.notify.mockClear();
    await request(user.stepped, "second.try@example.com");
    const second = confirmToken();

    expect((await rowOf(user.id)).pendingEmail).toBe("second.try@example.com");
    // The first token must be dead, not merely superseded in the UI — a live
    // one would let an address the person changed their mind about win.
    expect((await follow(first)).headers.location).toContain("status=invalid");
    expect((await follow(second)).headers.location).toContain("status=changed");
    expect((await rowOf(user.id)).email).toBe("second.try@example.com");
  });
});

describe("both addresses are told, and told different things (AC5)", () => {
  it("notifies the OLD address that a change was requested", async () => {
    const user = await steppedUpUser({ firstName: "Sara" });

    await request(user.stepped, "new.address@example.com");

    const [, context, options] = sends("account.email_change_requested")[0]!;
    // To the old address, because that is where the real owner still is.
    expect(options).toMatchObject({ user: user.email });
    expect(context).toMatchObject({ newEmail: "new.address@example.com", firstName: "Sara" });
  });

  it("sends the confirmation link to the NEW address only", async () => {
    const user = await steppedUpUser();

    await request(user.stepped, "new.address@example.com");

    const [, , options] = sends("account.email_change_confirm")[0]!;
    expect(options).toMatchObject({ user: "new.address@example.com" });
    // And the link never goes to the old address — that address is being told,
    // not asked.
    for (const [, context] of sends("account.email_change_requested")) {
      expect(JSON.stringify(context)).not.toContain("verify-email");
    }
  });

  it("does not collapse the second request's mail into the first's", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "first.try@example.com");
    await request(user.stepped, "second.try@example.com");

    expect(sends("account.email_change_confirm")).toHaveLength(2);
    expect(sends("account.email_change_requested")).toHaveLength(2);

    // Counting calls is not enough — `notify()` is mocked here, so it would
    // count two calls that the real one collapses into one send. The dedupe
    // key is the mechanism, so the key is what gets asserted: both notices go
    // to the SAME old address, and a key of `email-change-${userId}` would
    // mean the owner is told about the first change and never about the second.
    const keys = sends("account.email_change_requested").map(
      (call) => (call[2] as { dedupeKey?: string }).dedupeKey,
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("an address that is taken is refused without saying so (AC6)", () => {
  it("answers exactly as it would for a free address", async () => {
    const other = await asUser(app);
    const user = await steppedUpUser();

    const taken = await request(user.stepped, other.email);
    const free = await request(user.stepped, "nobody-has-this@example.com");

    expect(taken.statusCode).toBe(free.statusCode);
    // Byte-identical apart from the address the caller themselves typed: the
    // pending state is stored either way, so `GET /me/profile` cannot be used
    // as an oracle either.
    expect(taken.json().pending.email).toBe(other.email);
    expect(free.json().pending.email).toBe("nobody-has-this@example.com");
  });

  it("sends no confirmation link to an address that already has an account", async () => {
    const other = await asUser(app);
    const user = await steppedUpUser();

    await request(user.stepped, other.email);

    // The refusal is the ABSENCE of a link, not a message. Somebody else's
    // account is not disturbed and the change can never complete.
    expect(sends("account.email_change_confirm")).toHaveLength(0);
    expect(sends("account.email_change_requested")).toHaveLength(1);
    expect((await rowOf(other.id)).email).toBe(other.email);
  });

  it("refuses at confirmation time too, when the address is taken in between", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "contested@example.com");
    const token = confirmToken();
    // Somebody registers it while the request is open.
    await asUser(app, { email: "contested@example.com" });

    const res = await follow(token);

    expect(res.headers.location).toContain("status=unavailable");
    const row = await rowOf(user.id);
    expect(row.email).toBe(user.email);
    expect(row.pendingEmail).toBeNull();
  });
});

describe("a change can be called off (AC7)", () => {
  it("clears the pending state and leaves the current address untouched", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "new.address@example.com");
    const token = confirmToken();

    const res = await cancel(user.stepped);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ pending: null });
    const row = await rowOf(user.id);
    expect(row.email).toBe(user.email);
    expect(row.pendingEmail).toBeNull();
    // The link dies with it — otherwise "cancel" only hides the change.
    expect((await follow(token)).headers.location).toContain("status=invalid");
  });

  it("is not an error when there is nothing to cancel", async () => {
    const user = await steppedUpUser();
    expect((await cancel(user.stepped)).statusCode).toBe(200);
  });
});

describe("recent proof of identity is required (the step-up wall)", () => {
  it("refuses a session that has not re-authenticated recently", async () => {
    const user = await asUser(app);

    const res = await request(user.cookie, "new.address@example.com");

    // A stolen session cookie alone is exactly the attacker's position, and
    // moving the recovery channel is the most valuable thing they could do
    // with it.
    expect(res.statusCode).toBe(403);
    expect((await rowOf(user.id)).pendingEmail).toBeNull();
    expect(sends("account.email_change_confirm")).toHaveLength(0);
  });

  it("refuses the cancellation without it too", async () => {
    const user = await asUser(app);
    expect((await cancel(user.cookie)).statusCode).toBe(403);
  });

  it("refuses an unauthenticated caller", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/me/profile/email",
      payload: { email: "new.address@example.com" },
      remoteAddress: freshAddress(),
    });
    expect(res.statusCode).toBe(401);
  });

  it("accepts a step-up minted by an ordinary sign-in", async () => {
    // The wall is only fair if every account can pass it. A passwordless
    // customer has no password and no second factor to step up WITH, so
    // completing any sign-in has to open the window — otherwise this route is
    // unreachable for most of the people who own accounts.
    const user = await asUser(app);
    const verify = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: user.email, code: await codeFor(user.email) },
      remoteAddress: freshAddress(),
    });
    const cookies = String(verify.headers["set-cookie"]);
    expect(cookies).toContain("step_up=");
  });
});

/** Request an OTP and read the code out of the notification, as the auth suites do. */
async function codeFor(email: string): Promise<string> {
  await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { email },
    remoteAddress: freshAddress(),
  });
  const call = notifyMock.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1);
  return String((call?.[1] as { code?: string }).code);
}

/**
 * ─── The endpoint contract (M30 T30.17) ──────────────────────────────────────
 *
 * The blocks above are organised by M34 T34.6b's acceptance criteria and cover
 * the FLOW: what moves when, who is told, and what a mistyped address costs.
 * They are not duplicated here. What follows is what the flow tests do not ask
 * — the classes every endpoint owes, and the two that only exist because these
 * particular endpoints choose their own recipient and their own moment.
 *
 * The titles below carry the em dash on purpose: `_meta/conventions.test.ts`
 * reads a file's endpoints out of them, so before this block the whole flow
 * suite registered as covering nothing.
 */

describe("POST /me/profile/email — request a change of the account's address", () => {
  /** Same session, a DIFFERENT address every time — the ceiling must not care. */
  const fromAnywhere = (cookie: string, email: string) =>
    app.inject({
      method: "POST",
      url: "/me/profile/email",
      headers: { cookie },
      payload: { email },
      remoteAddress: freshAddress(),
    });

  it("S1 429 🔴 — the five-an-hour ceiling follows the ACCOUNT, not the address", async () => {
    // The route's own comment says why the limit exists: the confirmation goes
    // to an address the caller names, so an unmetered endpoint is a relay for
    // one message at a time. An IP-keyed ceiling would be no ceiling at all —
    // anybody able to change their source address would send as many as they
    // liked. Every request below comes from a different address.
    const user = await steppedUpUser();

    const codes: number[] = [];
    for (let n = 0; n < 7; n += 1) {
      codes.push((await fromAnywhere(user.stepped, `relay-${n}@example.com`)).statusCode);
    }

    expect(codes.filter((c) => c === 200).length, `codes: ${codes.join(",")}`).toBe(5);
    expect(codes.slice(5), "the sixth and seventh are refused").toEqual([429, 429]);
  });

  it("S2 429 — the refusal is the standard envelope, and it wrote nothing", async () => {
    const user = await steppedUpUser();
    for (let n = 0; n < 5; n += 1) await fromAnywhere(user.stepped, `full-${n}@example.com`);
    const before = (await rowOf(user.id)).pendingEmail;

    expectError(await fromAnywhere(user.stepped, "over@example.com"), 429);
    expect((await rowOf(user.id)).pendingEmail, "a refused request changes nothing").toBe(before);
  });

  it("S3 422 — a malformed address names the field it refused", async () => {
    // The shape check is deliberately weak in the schema (`maxLength` only) so
    // that ONE place decides what an address is. That makes this a 422 from the
    // service rather than a 400 from Fastify — and `details.fields` still has
    // to name `email`, because the form renders the message beside the input.
    const user = await steppedUpUser();
    const envelope = expectError(await request(user.stepped, "not-an-address"), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("email");
  });

  it("S4 400 — the body is closed, and a missing address is a schema error", async () => {
    const user = await steppedUpUser();
    expectValidationError(
      await app.inject({
        method: "POST",
        url: "/me/profile/email",
        headers: { cookie: user.stepped },
        payload: {},
        remoteAddress: freshAddress(),
      }),
      "email",
    );
    expectValidationError(
      await app.inject({
        method: "POST",
        url: "/me/profile/email",
        headers: { cookie: user.stepped },
        payload: { email: "ok@example.com", userId: "somebody-else" },
        remoteAddress: freshAddress(),
      }),
    );
  });

  it("S5 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(
      await app.inject({
        method: "POST",
        url: "/me/profile/email",
        payload: { not: "even an email" },
        remoteAddress: freshAddress(),
      }),
      401,
      "UNAUTHORIZED",
    );
    expect(envelope.details?.fields, "the guard runs before the schema does").toBeUndefined();
  });

  it("S7 200 round-trip — all three columns are written, not just the address", async () => {
    // The visible half is `pendingEmail`, and the criterion block above proves
    // it is normalised. The half nothing else reads back is the pair that makes
    // the link work at all: a request that stored the address and no token
    // hash would look completely correct on the wire and send a link that can
    // never be followed.
    const user = await steppedUpUser();

    const res = await request(user.stepped, "Round.Trip@Example.COM");

    const row = await rowOf(user.id);
    expect(row.pendingEmail).toBe("round.trip@example.com");
    expect(row.pendingEmailTokenHash).toEqual(expect.any(String));
    expect(row.pendingEmailExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    // The stored hash is a hash — the raw token exists only in the mail.
    expect(row.pendingEmailTokenHash).not.toBe(confirmToken());
    expect(row.pendingEmailTokenHash).toBe(hashOpaqueToken(confirmToken()));
    expect(res.json().pending.expiresAt).toBe(row.pendingEmailExpiresAt!.toISOString());
  });

  it("S6 200 — the response carries the pending state and nothing else", async () => {
    const user = await steppedUpUser();
    const body = (await request(user.stepped, "shape@example.com")).json();
    expect(Object.keys(body)).toEqual(["pending"]);
    expect(Object.keys(body.pending).sort()).toEqual(["email", "expiresAt"]);
    expectNoPii(body);
  });
});

describe("DELETE /me/profile/email — cancel a pending change", () => {
  it("S1 200 🔴 — cancelling is scoped to the caller", async () => {
    // Both people have a change open. The route takes no id, so the only thing
    // deciding whose request is cancelled is the session — and a handler that
    // cleared by pending ADDRESS, or by nothing at all, would pass every
    // single-actor test in this file.
    const alice = await steppedUpUser();
    const bob = await steppedUpUser();
    await request(alice.stepped, "alice-new@example.com");
    await request(bob.stepped, "bob-new@example.com");

    expect((await cancel(bob.stepped)).statusCode).toBe(200);

    expect((await rowOf(bob.id)).pendingEmail).toBeNull();
    expect((await rowOf(alice.id)).pendingEmail, "Alice's request is untouched").toBe(
      "alice-new@example.com",
    );
  });

  it("S2 200 — a second cancellation is still a 200 and still a no-op", async () => {
    const user = await steppedUpUser();
    await request(user.stepped, "twice@example.com");

    expect((await cancel(user.stepped)).json()).toEqual({ pending: null });
    expect((await cancel(user.stepped)).json()).toEqual({ pending: null });
    const row = await rowOf(user.id);
    expect([row.pendingEmail, row.pendingEmailTokenHash, row.pendingEmailExpiresAt]).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("S3 401 — no credentials", async () => {
    expectError(await app.inject({ method: "DELETE", url: "/me/profile/email" }), 401);
  });
});

describe("GET /auth/verify-email/{token} — follow a link from an email", () => {
  /** A plain address-verification link, the kind an admin-issued invite sends. */
  async function verificationLink(userId: string, expiresAt: Date) {
    const raw = `raw-${Math.random().toString(36).slice(2)}-${userId}`;
    await prisma.user.update({
      where: { id: userId },
      data: {
        emailVerificationTokenHash: hashOpaqueToken(raw),
        emailVerificationExpiresAt: expiresAt,
      },
    });
    return raw;
  }

  const statusOf = (location: string) => new URL(location).searchParams.get("status");
  const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000);
  const anHourAgo = () => new Date(Date.now() - 60 * 60 * 1000);

  it("S1 302 round-trip — a live link verifies the address and burns itself", async () => {
    const user = await asUser(app, { emailVerifiedAt: null });
    const token = await verificationLink(user.id, inAnHour());

    const res = await follow(token);
    expect(res.statusCode).toBe(302);
    expect(statusOf(res.headers.location as string)).toBe("verified");

    const row = await rowOf(user.id);
    expect(row.emailVerifiedAt).not.toBeNull();
    expect(
      [row.emailVerificationTokenHash, row.emailVerificationExpiresAt],
      "the link is single-use — the row is cleared, not merely marked",
    ).toEqual([null, null]);

    expect(statusOf((await follow(token)).headers.location as string), "a replay is invalid").toBe(
      "invalid",
    );
  });

  it("S2 302 🔴 — an expired link does NOT verify the address", async () => {
    // The outcome is a query parameter rather than a status code, so a mistake
    // here reads as a working link that renders the wrong page. The half that
    // matters is not the word `expired` — it is that nothing was written.
    const user = await asUser(app, { emailVerifiedAt: null });
    const token = await verificationLink(user.id, anHourAgo());

    expect(statusOf((await follow(token)).headers.location as string)).toBe("expired");
    expect((await rowOf(user.id)).emailVerifiedAt).toBeNull();
  });

  it("S3 302 — a DIFFERENT input: a token nobody issued", async () => {
    expect(statusOf((await follow("nothing-was-ever-this")).headers.location as string)).toBe(
      "invalid",
    );
  });

  it("S4 302 🔴 — every outcome is a redirect; the endpoint never answers an envelope", async () => {
    // It is opened by a mail client's browser, which shows whatever comes back.
    // A 4xx here is a raw JSON error page in front of a customer, so the
    // contract is that there is no 4xx — including for a token of the wrong
    // shape entirely.
    for (const token of ["x", "../../etc/passwd", "a".repeat(100), "%00"]) {
      const res = await follow(encodeURIComponent(token));
      expect(res.statusCode, `token ${token}`).toBe(302);
      expect(["invalid", "expired"]).toContain(statusOf(res.headers.location as string));
    }
  });

  it("S6 302 — the branded page now survives a token five times the real one", async () => {
    // 🔴 This asserted 414 at 101 characters: `maxParamLength` was unset, so
    // Fastify's default of 100 answered before the handler existed and the
    // branded-page promise stopped there, in a raw JSON body. #876 raised the
    // ceiling to `MAX_PATH_PARAM_LENGTH`, so a mistyped or truncated link is a
    // redirect like every other bad token.
    //
    // The real token is 64 characters — `generateOpaqueToken` is 48 random
    // bytes, base64url — so this pins that the headroom is now generous rather
    // than 36 characters.
    expect(new URL("http://x/a/" + "t".repeat(64)).pathname.length).toBe(3 + 64);
    const res = await follow("t".repeat(320));
    expect(res.statusCode).toBe(302);
    expect(["invalid", "expired"]).toContain(statusOf(res.headers.location as string));

    // Past the router's ceiling there is still no page to brand — but the body
    // is the contract envelope now, not Fastify's own shape, and the code names
    // the 414 rather than the 400 it was borrowing from (#1038).
    const past = await follow("t".repeat(MAX_PATH_PARAM_LENGTH + 10));
    expect(past.statusCode).toBe(414);
    expect((past.json() as { error?: { code?: string } }).error?.code).toBe("URI_TOO_LONG");
  });

  it("S5 302 — it is public: no session is needed and none is created", async () => {
    const user = await asUser(app, { emailVerifiedAt: null });
    const token = await verificationLink(user.id, inAnHour());

    const res = await follow(token);
    expect(res.statusCode).toBe(302);
    expect(res.headers["set-cookie"], "following a link must not sign anybody in").toBeUndefined();
  });
});
