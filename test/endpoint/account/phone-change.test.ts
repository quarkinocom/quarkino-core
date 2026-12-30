import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The two-phase phone change (#1086).
 *
 * `User.phone` is a sign-in identifier — `identifiers.ts` resolves a typed
 * number to an account through it and `password-login.ts` signs that account in
 * — and `PATCH /me/profile` used to write one on nobody's word. Every assertion
 * here says one of two things: until the code comes back NOTHING has moved, and
 * a number somebody else holds is answered exactly as a free one.
 *
 * 🔴 What this file cannot see, stated so the next reader does not assume it:
 * it exercises the flow through the HTTP surface with `notify` mocked, so it
 * proves what was ASKED to be sent and never that an SMS left the building. The
 * provider contract is `providers/registry.test.ts`'s; the routing is
 * `notify`'s own tests. A gateway that accepted the send and dropped it would
 * be invisible here. So was a send path that dropped the phone number before
 * anything was written (#1289): `notify-phone-addressing.test.ts` runs this
 * flow with `notify` real.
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
const { setFeature } = await import("../../helpers/features.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { asCookieUser } = await import("../../helpers/step-up.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  // The code travels by SMS, which is off until an operator turns it on.
  await setFeature("sms_notifications", true);
  vi.clearAllMocks();
});

let phoneSequence = 0;
/** Unique per call — `User.phone` is unique, and half this file is about that. */
const freshPhone = () => {
  phoneSequence += 1;
  return `+39340${String(1000000 + phoneSequence).slice(0, 7)}`;
};

/**
 * An SMS gateway. `requestPhoneChange` refuses a number no channel can reach,
 * so without one of these every case below fails for the wrong reason — and
 * looks the same doing it, because a refusal also leaves the column unchanged.
 */
const smsGateway = (destinationMatch: string[] = []) =>
  prisma.notificationChannel.create({
    data: {
      name: `sms-${phoneSequence}-${Math.random().toString(36).slice(2, 8)}`,
      type: "SMS_TWILIO",
      isActive: true,
      destinationMatch,
      config: {},
    },
  });

const ask = async (cookie: string, phone: string | null) =>
  app.inject({
    method: "PATCH",
    url: "/me/profile",
    headers: await asCookieUser(app, cookie),
    payload: { phone },
  });

const confirm = (cookie: string, code: string) =>
  app.inject({
    method: "POST",
    url: "/me/profile/phone/confirm",
    headers: { cookie },
    payload: { code },
  });

const cancel = (cookie: string) =>
  app.inject({ method: "DELETE", url: "/me/profile/phone", headers: { cookie } });

const profile = (cookie: string) =>
  app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });

/** The `notify()` calls for one event key, with their context and recipients. */
const sends = (eventKey: string) =>
  notifyMock.notify.mock.calls.filter((call) => call[0] === eventKey);

/** The code the NEW number was sent. */
const sentCode = (): string => {
  const call = sends("account.phone_change_confirm")[0];
  expect(call, "no code was sent at all").toBeDefined();
  return String((call![1] as { code: string }).code);
};

const rowOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

describe("nothing moves until the code comes back (AC1)", () => {
  it("S1 200 — the request stores a PENDING number and leaves the account alone", async () => {
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone() });
    const current = user.user.phone!;
    const next = freshPhone();

    expect((await ask(user.cookie, next)).statusCode).toBe(200);

    const row = await rowOf(user.id);
    expect(row.phone, "the number that signs in has not moved").toBe(current);
    expect(row.pendingPhone).toBe(next);
    expect(row.pendingPhoneCodeHash).not.toBeNull();
    expect(row.pendingPhoneExpiresAt).not.toBeNull();
    // 🔴 The code itself is NOT what is stored. A column holding the digits
    // would make a database read the same as intercepting the message.
    expect(row.pendingPhoneCodeHash).not.toContain(sentCode());
  });

  it("S1b — the old number still resolves the account while a change is open", async () => {
    // The point of two phases, stated as the thing a person would notice: a
    // mistyped number must not cost them their way in.
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone() });
    await ask(user.cookie, freshPhone());

    const { findUserByIdentifier } = await import("../../../src/services/auth/identifiers.js");
    const match = await findUserByIdentifier(user.user.phone!, ["phone"]);
    expect(match?.user.id).toBe(user.id);
  });

  it("S2 200 — the code commits the number AND stamps it verified", async () => {
    await smsGateway();
    const user = await asUser(app);
    const next = freshPhone();
    await ask(user.cookie, next);

    const res = await confirm(user.cookie, sentCode());
    expect(res.statusCode).toBe(200);
    expect(res.json().outcome).toBe("changed");

    const row = await rowOf(user.id);
    expect(row.phone).toBe(next);
    // 🔴 The column the issue is named for. `phoneVerifiedAt` is read by the
    // privacy export and the admin mapper and was set by NO flow in the tree;
    // this is the one write that sets it.
    expect(row.phoneVerifiedAt).not.toBeNull();
    // The pending state goes in the same statement, so the code cannot open a
    // change that has already happened.
    expect(row.pendingPhone).toBeNull();
    expect(row.pendingPhoneCodeHash).toBeNull();
    expect(row.pendingPhoneExpiresAt).toBeNull();
  });

  it("S2b 200 — a spent code does not work twice", async () => {
    await smsGateway();
    const user = await asUser(app);
    await ask(user.cookie, freshPhone());
    const code = sentCode();

    expect((await confirm(user.cookie, code)).statusCode).toBe(200);
    // The second attempt finds no pending change, which is the same answer a
    // fabricated code gets.
    expectError(await confirm(user.cookie, code), 422);
  });
});

describe("moving or removing the number asks for a fresh step-up (F-070)", () => {
  const plain = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: "/me/profile", headers: { cookie }, payload });

  it("S12 403 🔒 — moving the number without a fresh step-up is refused, and nothing is spent (F-070)", async () => {
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone() });
    const current = user.user.phone!;

    const res = await plain(user.cookie, { phone: freshPhone() });
    expectError(res, 403, "STEP_UP_REQUIRED");

    const row = await rowOf(user.id);
    expect(row.phone, "the stored number has not moved").toBe(current);
    expect(row.pendingPhone).toBeNull();
    expect(row.pendingPhoneCodeHash).toBeNull();
    expect(
      ((await profile(user.cookie)).json() as { profile: { pendingPhone: unknown } }).profile
        .pendingPhone,
    ).toBeNull();
    expect(sends("account.phone_change_confirm"), "no code was sent").toHaveLength(0);
    expect(sends("account.phone_change_requested"), "no notice was sent").toHaveLength(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S12b 403 🔒 — removing the number without a fresh step-up is refused (F-070)", async () => {
    const user = await asUser(app, { phone: freshPhone() });
    const current = user.user.phone!;

    const res = await plain(user.cookie, { phone: null });
    expectError(res, 403, "STEP_UP_REQUIRED");
    expect((await rowOf(user.id)).phone).toBe(current);
  });

  it("S12c 200 — the same move WITH a fresh step-up goes through; plain edits and a repeated number need none (F-070)", async () => {
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone() });
    const current = user.user.phone!;
    const next = freshPhone();

    const moved = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, user.cookie),
      payload: { phone: next },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect((await rowOf(user.id)).pendingPhone).toBe(next);

    expect((await plain(user.cookie, { firstName: "Jane" })).statusCode).toBe(200);
    expect((await plain(user.cookie, { phone: current })).statusCode).toBe(200);
    expect((await rowOf(user.id)).phone).toBe(current);
  });
});

describe("a number somebody else holds is not distinguishable (AC2)", () => {
  it("S3 200 🔴 — taken and free produce the same status and the same body shape", async () => {
    await smsGateway();
    const owner = await asUser(app, { phone: freshPhone() });
    const taken = owner.user.phone!;

    const a = await asUser(app);
    const b = await asUser(app);
    const onTaken = await ask(a.cookie, taken);
    const onFree = await ask(b.cookie, freshPhone());

    // Asserted as EQUALITY, not as "200 for a taken number". Pinning only one
    // side would stay green if the other started answering differently, and the
    // signal an enumerator reads is the difference.
    expect(onTaken.statusCode).toBe(onFree.statusCode);
    expect(Object.keys(onTaken.json().profile).sort()).toEqual(
      Object.keys(onFree.json().profile).sort(),
    );
    expect(onTaken.json().profile.pendingPhone).toBe(taken);
  });

  it("S3b — only the CODE differs, and the notice is sent either way", async () => {
    // What actually separates the two cases, named so a reader does not have to
    // infer it: the pending row is written, the account's email is told, and no
    // SMS is produced — so the change simply expires, the way a typo would.
    await smsGateway();
    const owner = await asUser(app, { phone: freshPhone() });
    const claimant = await asUser(app);

    await ask(claimant.cookie, owner.user.phone!);

    expect(sends("account.phone_change_requested")).toHaveLength(1);
    expect(sends("account.phone_change_confirm")).toHaveLength(0);
    expect((await rowOf(claimant.id)).pendingPhone).toBe(owner.user.phone);
  });

  it("S3c 200 — and it cannot be completed, whatever code is tried", async () => {
    await smsGateway();
    const owner = await asUser(app, { phone: freshPhone() });
    const claimant = await asUser(app);
    await ask(claimant.cookie, owner.user.phone!);

    // The genuine owner's account is untouched however this ends.
    expectError(await confirm(claimant.cookie, "000000"), 422);
    expect((await rowOf(owner.id)).phone).toBe(owner.user.phone);
  });

  it("S3d 200 — a number claimed WHILE the change was open reports `unavailable`", async () => {
    // The race the unique index would otherwise decide. Checked again at
    // confirm time because the request-time check is fifteen minutes stale by
    // then, and the person deserves to be told which of the two things happened.
    await smsGateway();
    const claimant = await asUser(app);
    const contested = freshPhone();
    await ask(claimant.cookie, contested);
    const code = sentCode();

    // Somebody else takes it in the meantime.
    await asUser(app, { phone: contested });

    const res = await confirm(claimant.cookie, code);
    expect(res.statusCode).toBe(200);
    expect(res.json().outcome).toBe("unavailable");
    const row = await rowOf(claimant.id);
    expect(row.phone, "and their own number is not damaged by losing").toBeNull();
    expect(row.pendingPhone, "the dead change is cleared rather than left open").toBeNull();
  });
});

describe("the notice, and who hears about it (AC3)", () => {
  it("S4 — the account's EMAIL is told, and the code goes to the NEW number", async () => {
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone(), firstName: "Jane" });
    const next = freshPhone();

    await ask(user.cookie, next);

    const [notice] = sends("account.phone_change_requested");
    expect(notice?.[2]).toMatchObject({ user: user.email });
    expect(notice?.[1]).toMatchObject({ firstName: "Jane", newPhone: next });
    // 🔴 Not to the OLD number, which is the difference from the email change.
    // On an account whose number was squatted in the first place the old one is
    // not the owner's, and it may be absent entirely.
    expect(JSON.stringify(notice?.[2])).not.toContain(user.user.phone!);

    const [code] = sends("account.phone_change_confirm");
    expect(code?.[2]).toMatchObject({ user: next });
  });

  it("S4b — the notice never carries the code", async () => {
    await smsGateway();
    const user = await asUser(app);
    await ask(user.cookie, freshPhone());

    const [notice] = sends("account.phone_change_requested");
    expect(JSON.stringify(notice?.[1])).not.toContain(sentCode());
  });
});

describe("a number nothing can reach is refused up front (AC4)", () => {
  it("S5 422 — no SMS gateway at all", async () => {
    const user = await asUser(app);
    const envelope = expectError(await ask(user.cookie, freshPhone()), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("phone");
    const row = await rowOf(user.id);
    expect(row.pendingPhone, "nothing is stored, so nothing lapses in silence").toBeNull();
  });

  it("S5b 422 🔴 — a gateway that does not carry THIS dialing code", async () => {
    // The narrower half, and the one a "is SMS configured at all" check would
    // miss. A channel declares the prefixes it reaches; an Italian number sent
    // through an Iran-only gateway is a delivery failure and a per-message bill,
    // not a fallback.
    await smsGateway(["+98"]);
    const user = await asUser(app);
    expectError(await ask(user.cookie, freshPhone()), 422);
    expect(sends("account.phone_change_confirm")).toHaveLength(0);
  });

  it("S5c 200 — and the same gateway serves a number it does declare", async () => {
    // The complement, so S5b is known to be measuring the prefix rather than a
    // channel that never works.
    await smsGateway(["+98"]);
    const user = await asUser(app);
    expect((await ask(user.cookie, "+989121234567")).statusCode).toBe(200);
  });

  it("S5d 422 🔴 — a gateway, and SMS switched off (M72 T72.9)", async () => {
    // The send path records an SMS SKIPPED while its feature is off, so a
    // change opened now would wait for a code that is never sent.
    await smsGateway();
    await setFeature("sms_notifications", false);
    const user = await asUser(app);
    const envelope = expectError(await ask(user.cookie, freshPhone()), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("phone");
    expect((await rowOf(user.id)).pendingPhone).toBeNull();
    expect(sends("account.phone_change_confirm")).toHaveLength(0);
  });

  it("S5e 422 — a gateway, and the kill switch thrown", async () => {
    await smsGateway();
    await prisma.setting.upsert({
      where: { key: "notifications_metered_kill_switch" },
      update: { value: true },
      create: {
        key: "notifications_metered_kill_switch",
        group: "notifications",
        label: "Kill switch",
        type: "BOOLEAN",
        value: true,
      },
    });
    const user = await asUser(app);
    expectError(await ask(user.cookie, freshPhone()), 422);
    expect((await rowOf(user.id)).pendingPhone).toBeNull();
  });
});

describe("cancelling, and the pending state on the profile (AC5)", () => {
  it("S6 200 — DELETE drops the pending change and the profile says so", async () => {
    await smsGateway();
    const user = await asUser(app);
    const next = freshPhone();
    await ask(user.cookie, next);
    expect((await profile(user.cookie)).json().profile.pendingPhone).toBe(next);

    expect((await cancel(user.cookie)).statusCode).toBe(200);

    expect((await profile(user.cookie)).json().profile.pendingPhone).toBeNull();
    const row = await rowOf(user.id);
    expect(row.pendingPhoneCodeHash, "the code dies with it").toBeNull();
  });

  it("S6b 200 — cancelling nothing is not an error", async () => {
    // A 404 here would report whether a change was in flight, to a caller who
    // may be the attacker rather than the owner.
    const user = await asUser(app);
    expect((await cancel(user.cookie)).statusCode).toBe(200);
  });

  it("S6c 200 — clearing the number clears the request with it", async () => {
    // Somebody removing their number is not still asking for a new one. Removal
    // is immediate on purpose: proof is what it takes to CLAIM an identifier,
    // and demanding some to give one up would strand a person who has lost
    // their phone.
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone() });
    await ask(user.cookie, freshPhone());

    expect((await ask(user.cookie, null)).statusCode).toBe(200);

    const row = await rowOf(user.id);
    expect(row.phone).toBeNull();
    expect(row.pendingPhone).toBeNull();
  });

  it("S7 200 — an EXPIRED pending change reports `expired`, not success", async () => {
    // 200, not 422: the code WAS this caller's, and "your window closed" needs
    // different advice from "that code is wrong" (the scenario doc's "three
    // outcomes, one status code"). The title said 422 until #1125 and the test
    // never asserted a status, so nothing noticed the two disagreeing.
    await smsGateway();
    const user = await asUser(app);
    await ask(user.cookie, freshPhone());
    const code = sentCode();

    await prisma.user.update({
      where: { id: user.id },
      data: { pendingPhoneExpiresAt: new Date(Date.now() - 1000) },
    });

    const res = await confirm(user.cookie, code);
    expect(res.statusCode).toBe(200);
    expect(res.json().outcome).toBe("expired");
    const row = await rowOf(user.id);
    expect(row.phone, "an expired code commits nothing").toBeNull();
    expect(row.pendingPhone, "and the lapsed row is cleared").toBeNull();
  });
});

describe("POST /me/profile/phone/confirm — finish a change with the code sent to the new number", () => {
  it("S8 422 🔴 — another person's live code does not complete MY change", async () => {
    // The reason `confirmPhoneChange` looks the row up by the code's hash and
    // then checks the caller, rather than loading the caller and comparing: a
    // valid code must still be valid for exactly one account.
    await smsGateway();
    const victim = await asUser(app);
    const attacker = await asUser(app);
    const victimNumber = freshPhone();
    const attackerNumber = freshPhone();

    await ask(victim.cookie, victimNumber);
    const victimCode = sentCode();
    await ask(attacker.cookie, attackerNumber);

    expectError(await confirm(attacker.cookie, victimCode), 422);
    expect((await rowOf(attacker.id)).phone).toBeNull();
    expect((await rowOf(victim.id)).pendingPhone, "and the victim's change is untouched").toBe(
      victimNumber,
    );
  });

  it("S8b 422 🔴 — a code naming NO change and another account's live code are the same refusal", async () => {
    // Two different facts behind one answer (#1125 AC3). If they differed in
    // any byte, the second would confirm to its holder that the code they had
    // is live for SOMEBODY — a pending change on an account they do not own.
    await smsGateway();
    const victim = await asUser(app);
    const caller = await asUser(app);
    await ask(victim.cookie, freshPhone());
    const victimCode = sentCode();

    // The caller has no change pending at all. Any code but the victim's.
    const unissued = victimCode === "000000" ? "000001" : "000000";
    const nothingPending = await confirm(caller.cookie, unissued);
    const somebodyElses = await confirm(caller.cookie, victimCode);

    expectError(nothingPending, 422);
    expectError(somebodyElses, 422);
    expect(somebodyElses.json()).toEqual(nothingPending.json());
    expect((await rowOf(victim.id)).pendingPhone, "the victim's change survives").not.toBeNull();
  });

  it("S9 401 — no credentials, whatever the body", async () => {
    expectError(
      await app.inject({
        method: "POST",
        url: "/me/profile/phone/confirm",
        payload: { code: "000000" },
      }),
      401,
    );
  });

  it("S9b 400 — an empty code is refused by the schema, before any lookup", async () => {
    // The schema pins `minLength: 1` and a generous `maxLength`, and pins no
    // exact length on purpose: a body that rejected five digits differently
    // from a wrong six-digit one would answer "how long is the code" to
    // somebody who was never sent one.
    const user = await asUser(app);
    expectError(await confirm(user.cookie, ""), 400);
  });

  it("S10 — a refusal carries no personal data", async () => {
    const user = await asUser(app);
    expectNoPii(expectError(await confirm(user.cookie, "000000"), 422));
  });
});

describe("DELETE /me/profile/phone — call off a change that has not completed", () => {
  it("S11 🔴 — it cancels by SESSION, not by pending number", async () => {
    // The route takes no identifier, so everything it acts on comes from the
    // session — which is exactly the shape that makes an ownership bug
    // invisible. A handler that cleared by pending VALUE, or with an unscoped
    // `updateMany`, would pass every single-actor case in this file.
    await smsGateway();
    const alice = await asUser(app);
    const bob = await asUser(app);
    const contested = freshPhone();
    await ask(alice.cookie, contested);
    await ask(bob.cookie, contested);

    expect((await cancel(bob.cookie)).statusCode).toBe(200);

    expect((await rowOf(bob.id)).pendingPhone).toBeNull();
    expect((await rowOf(alice.id)).pendingPhone, "Alice's request survives Bob's").toBe(contested);
  });

  it("S12 401 — no credentials", async () => {
    expectError(await app.inject({ method: "DELETE", url: "/me/profile/phone" }), 401);
  });
});

describe("POST /me/profile/phone/code — prove the number the account already has", () => {
  const requestCode = (cookie: string) =>
    app.inject({ method: "POST", url: "/me/profile/phone/code", headers: { cookie } });
  /** An account whose number support or an import wrote: a way in, and unproved. */
  const withUnprovedPhone = async () => {
    const user = await asUser(app);
    const phone = freshPhone();
    await prisma.user.update({ where: { id: user.id }, data: { phone, phoneVerifiedAt: null } });
    return { ...user, phone };
  };

  it("🔴 V1 — a code goes to that number, and typing it back verifies it, with no step-up", async () => {
    await smsGateway();
    const user = await withUnprovedPhone();
    expect((await profile(user.cookie)).json().profile.phoneVerified).toBe(false);

    const res = await requestCode(user.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().pending.phone).toBe(user.phone);
    expect(res.body).not.toContain(sentCode());
    expect(sends("account.phone_change_confirm")[0]![2]).toMatchObject({ user: user.phone });
    expect(sends("account.phone_change_requested"), "nothing is being changed").toEqual([]);
    expect((await rowOf(user.id)).phoneVerifiedAt, "asking proves nothing").toBeNull();

    const done = await confirm(user.cookie, sentCode());
    expect(done.json()).toEqual({ outcome: "changed", phone: user.phone });
    const after = (await profile(user.cookie)).json().profile;
    expect(after).toMatchObject({ phone: user.phone, phoneVerified: true, pendingPhone: null });
    expectError(await confirm(user.cookie, sentCode()), 422);
  });

  it("🔴 V2 — a verified number is 409 and none at all 422; neither sends", async () => {
    await smsGateway();
    const user = await withUnprovedPhone();
    await prisma.user.update({ where: { id: user.id }, data: { phoneVerifiedAt: new Date() } });
    expect(expectError(await requestCode(user.cookie), 409).key).toBe(
      "account.phone_already_verified",
    );
    const without = await asUser(app);
    await prisma.user.update({
      where: { id: without.id },
      data: { phone: null, phoneVerifiedAt: null },
    });
    expect(expectError(await requestCode(without.cookie), 422).key).toBe("account.phone_not_set");
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("V3 — a number nothing can reach is refused before anything is stored", async () => {
    const user = await withUnprovedPhone();
    expect(expectError(await requestCode(user.cookie), 422).key).toBe(
      "account.phone_verification_unavailable",
    );
    expect((await rowOf(user.id)).pendingPhone).toBeNull();
  });

  it("🔒 V4 — the code does not bring back a number that was replaced meanwhile", async () => {
    await smsGateway();
    const user = await withUnprovedPhone();
    await requestCode(user.cookie);
    const replaced = freshPhone();
    await prisma.user.update({ where: { id: user.id }, data: { phone: replaced } });

    const res = await confirm(user.cookie, sentCode());
    expect(res.json()).toEqual({ outcome: "unavailable", phone: replaced });
    const row = await rowOf(user.id);
    expect(row).toMatchObject({ phone: replaced, phoneVerifiedAt: null, pendingPhone: null });
  });

  it("🔒 V5 — another account's code does not verify mine", async () => {
    await smsGateway();
    const victim = await withUnprovedPhone();
    await requestCode(victim.cookie);
    const other = await withUnprovedPhone();
    expectError(await confirm(other.cookie, sentCode()), 422);
    expect((await rowOf(other.id)).phoneVerifiedAt).toBeNull();
    expect((await rowOf(victim.id)).phoneVerifiedAt).toBeNull();
  });

  it("🔴 V6 — changes and codes spend one budget: the seventh request in an hour is 429", async () => {
    await smsGateway();
    const user = await withUnprovedPhone();
    for (let n = 0; n < 3; n += 1)
      expect((await ask(user.cookie, freshPhone())).statusCode).toBe(200);
    for (let n = 0; n < 3; n += 1) expect((await requestCode(user.cookie)).statusCode).toBe(200);
    expect(expectError(await requestCode(user.cookie), 429).key).toBe(
      "account.phone_changed_too_often",
    );
  });

  it("V7 — an expired code verifies nothing; a guest is 401", async () => {
    await smsGateway();
    const user = await withUnprovedPhone();
    await requestCode(user.cookie);
    await prisma.user.update({
      where: { id: user.id },
      data: { pendingPhoneExpiresAt: new Date(Date.now() - 1000) },
    });
    expect((await confirm(user.cookie, sentCode())).json().outcome).toBe("expired");
    expect((await rowOf(user.id)).phoneVerifiedAt).toBeNull();
    expectError(await app.inject({ method: "POST", url: "/me/profile/phone/code" }), 401);
  });
});
