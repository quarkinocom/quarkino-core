import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the account holder's own profile (M30 T30.17).
 *   GET   /me/profile → docs/endpoints/scenarios/profile/GET_me_profile.md
 *   PATCH /me/profile → docs/endpoints/scenarios/profile/PATCH_me_profile.md
 *
 * The flow-level coverage — locale negotiation across requests, the metadata
 * merge across several updates — is `test/integration/profile.test.ts` and is
 * referenced from the scenario documents rather than repeated here.
 *
 * 🔴 The contrast worth carrying while reading this file: `profileResponseSchema`
 * declares its properties and does NOT open `additionalProperties`, so
 * fast-json-stringify strips anything the DTO grows. That is the opposite of
 * `GET /profiles/{handle}`, which declares `additionalProperties: true` and
 * strips nothing. Which layer is load-bearing differs between the two, and the
 * documents say which — a leak assertion that passes here may be passing
 * because of the schema, not because of the mapper.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asUser } = await import("../../helpers/actors.js");
const { asCookieUser } = await import("../../helpers/step-up.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  // A phone change sends its code by SMS, which is off until it is turned on.
  await setFeature("sms_notifications", true);
  vi.clearAllMocks();
});

let phoneSequence = 0;
/** Unique per call — `User.phone` is unique, and S9 below is about exactly that. */
const freshPhone = () => {
  phoneSequence += 1;
  return `+39340${String(1000000 + phoneSequence).slice(0, 7)}`;
};

/**
 * An SMS gateway, because a phone change now needs one (#1086).
 *
 * `requestPhoneChange` refuses a number no channel can reach, so without this
 * every phone case below would answer 422 for the wrong reason \u2014 and would
 * still LOOK like the flow working, because a refusal also leaves the column
 * unchanged. The row is the cheapest real one: `channelsForKind` reads
 * `isActive` and `destinationMatch`, and an empty match accepts everything.
 */
const smsGateway = () =>
  prisma.notificationChannel.create({
    data: { name: `sms-${phoneSequence}`, type: "SMS_TWILIO", isActive: true, config: {} },
  });

const read = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/profile${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const patch = async (cookie: string | undefined, body: Record<string, unknown>) =>
  app.inject({
    method: "PATCH",
    url: "/me/profile",
    payload: body,
    ...(cookie ? { headers: await asCookieUser(app, cookie) } : {}),
  });

/** A field this instance declares and asks of everybody on the profile screen. */
function declareCountryField(over: Record<string, unknown> = {}) {
  return prisma.profileFieldDefinition.create({
    data: {
      key: "country",
      type: "select",
      label: "Country",
      config: {
        options: [
          { value: "IT", label: "Italy" },
          { value: "NL", label: "Netherlands" },
        ],
      },
      isRequired: true,
      surfaces: ["profile"],
      ...over,
    },
  });
}

const PROFILE_KEYS = [
  "direction",
  "effectiveLocale",
  "email",
  "firstName",
  "id",
  "lastName",
  "marketingConsent",
  "metadata",
  "missingIdentifiers",
  "pendingEmail",
  "pendingEmailExpiresAt",
  "pendingPhone",
  "pendingPhoneExpiresAt",
  "phone",
  "phoneVerified",
  "preferredLocale",
  "twoFactor",
];

describe("GET /me/profile — the account holder reads their own record", () => {
  it("S1 200 — a fully populated account comes back whole", async () => {
    const user = await asUser(app, {
      firstName: "Jane",
      lastName: "Doe",
      phone: freshPhone(),
      marketingConsent: true,
      metadata: { nickname: "jd" },
    });

    const res = await read(user.cookie);
    expect(res.statusCode).toBe(200);
    const { profile } = res.json();
    expect(profile).toMatchObject({
      id: user.id,
      email: user.email,
      firstName: "Jane",
      lastName: "Doe",
      marketingConsent: true,
      metadata: { nickname: "jd" },
    });
    expect(Object.keys(profile).sort()).toEqual(PROFILE_KEYS);
  });

  it("S2 200 — a DIFFERENT input: an account that has answered nothing", async () => {
    const user = await asUser(app);
    const { profile } = (await read(user.cookie)).json();
    // Nulls, not omissions: a form binding to `firstName` needs the key present.
    expect(profile).toMatchObject({ firstName: null, lastName: null, phone: null });
    expect(Object.keys(profile).sort()).toEqual(PROFILE_KEYS);
  });

  it("S3 200 🔴 — no credential material, and the two-factor block is a status only", async () => {
    // `twoFactor` is the field that would carry a secret if anything did: it is
    // derived from the same row that holds `twoFactorSecret` and the recovery
    // codes. The schema declares two keys; the assertion is that it has two.
    const user = await asUser(app, {
      twoFactorSecret: "SUPER-SECRET-SEED",
      passwordHash: "$argon2id$never-leaves",
    });

    const res = await read(user.cookie);
    expectNoPii(res.json());
    expect(res.body).not.toContain("SUPER-SECRET-SEED");
    expect(res.body).not.toContain("argon2id");
    expect(Object.keys(res.json().profile.twoFactor).sort()).toEqual([
      "enabled",
      "hasPasskey",
      "policy",
    ]);
  });

  it("S4 401 — no credentials, and a garbage token", async () => {
    expectError(await read(undefined), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/profile",
        headers: { authorization: "Bearer not-a-token" },
      }),
      401,
    );
  });

  it("S5 200 — the response says which language it was negotiated in", async () => {
    const user = await asUser(app);
    const { profile } = (await read(user.cookie, "?locale=fa")).json();
    // `preferredLocale` is what is stored; `effectiveLocale` is what THIS
    // request got. They differ here, which is the only way to tell them apart.
    expect(profile.effectiveLocale).toBe("fa");
    expect(profile.direction).toBe("rtl");
    expect(profile.preferredLocale).not.toBe("fa");
  });

  it("S6 200 🔴 — with a change pending, the CURRENT address is still `email` (AC5)", async () => {
    // The half of the two-phase change that this endpoint owns. The flow's own
    // suite proves the address still signs you in; what is asserted here is the
    // shape a client renders: `email` is the live one and the requested one is
    // beside it, never in place of it.
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        pendingEmail: "somewhere.else@example.com",
        pendingEmailTokenHash: "hash",
        pendingEmailExpiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    const { profile } = (await read(user.cookie)).json();
    expect(profile.email).toBe(user.email);
    expect(profile.pendingEmail).toBe("somewhere.else@example.com");
    expect(profile.pendingEmailExpiresAt).not.toBeNull();
  });
});

describe("PATCH /me/profile — the account holder edits their own record", () => {
  it("S1 200 round-trip — the edit is persisted, not merely echoed", async () => {
    const user = await asUser(app);

    const res = await patch(user.cookie, {
      firstName: "Jane",
      lastName: "Doe",
      marketingConsent: true,
    });

    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "user",
      { id: user.id },
      { firstName: "Jane", lastName: "Doe", marketingConsent: true },
    );
    expect((await read(user.cookie)).json().profile).toMatchObject({ firstName: "Jane" });
  });

  it("S1b 200 🔴 — a NUMBER is requested, not written (#1086)", async () => {
    // The whole of #1086 in one assertion. `User.phone` is a sign-in
    // identifier — `identifiers.ts` resolves it and `password-login.ts` signs
    // that account in — and this endpoint used to write one on nobody's word.
    //
    // Note what is checked: not that the response was 200 (it was before), but
    // that the COLUMN did not move. A fix that only changed the status code
    // would pass a test written the other way round.
    await smsGateway();
    const user = await asUser(app);
    const phone = freshPhone();

    expect((await patch(user.cookie, { firstName: "Jane", phone })).statusCode).toBe(200);

    // The rest of the edit applied in the same request; only the identifier
    // waited. A repair that refused the whole PATCH would be a different bug.
    await expectPersisted("user", { id: user.id }, { firstName: "Jane", phone: null });
    const profile = (await read(user.cookie)).json().profile;
    expect(profile.phone, "the number that signs in has not moved").toBeNull();
    expect(profile.pendingPhone, "and the person can see their request is open").toBe(phone);
    expect(profile.pendingPhoneExpiresAt).not.toBeNull();
  });

  it("S1c 422 — a number nothing can reach is refused before anything is stored", async () => {
    // No gateway at all. The alternative was to open a pending change and let
    // it lapse in silence, which is the same outcome fifteen minutes later with
    // no explanation.
    const user = await asUser(app);
    const envelope = expectError(await patch(user.cookie, { phone: freshPhone() }), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("phone");
    await expectPersisted("user", { id: user.id }, { phone: null, pendingPhone: null });
  });

  it("S2 200 — a DIFFERENT input: clearing a field is not the same as omitting it", async () => {
    const user = await asUser(app, { firstName: "Jane", phone: freshPhone() });
    await prisma.user.update({ where: { id: user.id }, data: { phoneVerifiedAt: new Date() } });

    await patch(user.cookie, { phone: null });

    // `firstName` was not mentioned and survives; `phone` was explicitly nulled,
    // and its verified mark with it: the mark belongs to the number (F-069).
    await expectPersisted(
      "user",
      { id: user.id },
      { firstName: "Jane", phone: null, phoneVerifiedAt: null },
    );
  });

  it("S3 400 🔴 — a phone that is not E.164 names the field (AC4)", async () => {
    const user = await asUser(app);
    // The pattern is on the request schema, so this is a 400 that the panel can
    // render inline. `details.fields` naming `phone` is the contract, not the
    // status code — a 400 with no field map is unusable in a form.
    expectValidationError(await patch(user.cookie, { phone: "0340 123 4567" }), "phone");
    expectValidationError(await patch(user.cookie, { phone: "+0123456789" }), "phone");
    await expectPersisted("user", { id: user.id }, { phone: null });
  });

  it("S4 422 🔴 — a declared profile field is validated by the registry (AC4)", async () => {
    // The bundle's AC 4 asks for "country". There is no country COLUMN on the
    // profile — the account's country lives on an address — so the shape the
    // criterion describes is a field this instance DECLARES. Validated by the
    // shared registry, refused with `details.fields` naming the key.
    await declareCountryField();
    const user = await asUser(app);

    const envelope = expectError(await patch(user.cookie, { metadata: { country: "ZZ" } }), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("country");
    // Untouched — a refused edit writes nothing, not even an empty bag.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).metadata).toBeNull();
  });

  it("S5 422 🔴 — a required declared field bites on an edit that never mentions it", async () => {
    // The sharp half of AC 4, and the one a naive implementation gets wrong: a
    // question that is only asked when the client happens to send it is not
    // required at all, and somebody who has never answered would sail past it
    // by editing their name (T34.5b AC4).
    await declareCountryField();
    const user = await asUser(app);

    const envelope = expectError(await patch(user.cookie, { firstName: "Jane" }), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("country");
    await expectPersisted("user", { id: user.id }, { firstName: null });
  });

  it("S6 200 — the same edit succeeds once the declared field is answered", async () => {
    // Otherwise S5 proves only that the endpoint is broken.
    await declareCountryField();
    const user = await asUser(app);

    const res = await patch(user.cookie, { firstName: "Jane", metadata: { country: "IT" } });

    expect(res.statusCode).toBe(200);
    await expectPersisted("user", { id: user.id }, { firstName: "Jane" });
    expect(res.json().profile.metadata).toMatchObject({ country: "IT" });
  });

  it("S7 400 — the email is immutable, and the body is closed", async () => {
    const user = await asUser(app);

    expectValidationError(await patch(user.cookie, { email: "new@example.com" }));
    expectValidationError(await patch(user.cookie, { role: "ADMIN" }));
    expectValidationError(await patch(user.cookie, { emailVerifiedAt: new Date().toISOString() }));

    await expectPersisted("user", { id: user.id }, { email: user.email, role: "CUSTOMER" });
  });

  it("S8 422 — a locale this instance has not enabled", async () => {
    const user = await asUser(app);
    const envelope = expectError(await patch(user.cookie, { preferredLocale: "zz" }), 422);
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("preferredLocale");
  });

  it("S9 200 🔴 — a phone somebody else holds is answered IDENTICALLY (#870, #1086)", async () => {
    // 🔴 This scenario used to assert the opposite, and the inversion is the
    // point. #870 could only meter the oracle and said so: *"What closes it is
    // the email flow's shape — accept the write, hold the number as pending,
    // and only commit it when a code sent TO that number comes back — and that
    // flow does not exist."* It exists now, so the 400 is gone.
    //
    // Asserted as EQUALITY between the taken and the free case rather than as
    // "200 for a taken number". A test that only pinned the taken case would
    // stay green if the free case started answering 403 — and the signal is the
    // difference, not either value.
    await smsGateway();
    const owner = await asUser(app, { phone: freshPhone() });
    const taken = owner.user.phone!;

    const a = await asUser(app);
    const b = await asUser(app);
    const onTaken = await patch(a.cookie, { phone: taken });
    const onFree = await patch(b.cookie, { phone: freshPhone() });

    expect(onTaken.statusCode).toBe(onFree.statusCode);
    expect(onTaken.statusCode).toBe(200);
    // Even the pending state reads the same: a caller cannot tell the two apart
    // from the body either.
    expect(onTaken.json().profile.pendingPhone).toBe(taken);
    expect(onFree.json().profile.pendingPhone).not.toBeNull();

    // And neither one moved the column, so the owner keeps their number.
    await expectPersisted("user", { id: a.id }, { phone: null });
    await expectPersisted("user", { id: owner.id }, { phone: taken });
  });

  it("S9b 429 — the probe is metered, so enumerating numbers is not free (#870)", async () => {
    // The ceiling is on the CHANGE, and what it bounds has moved rather than
    // gone (#1086). There is no collision left to meter — S9 proves a taken
    // number answers exactly as a free one — but every request now SPENDS an
    // SMS to a destination the caller chooses, which is the open-relay shape.
    // Every write below uses a FRESH number and every one succeeds until the
    // limit bites.
    await smsGateway();
    const user = await asUser(app);

    const codes: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      codes.push((await patch(user.cookie, { phone: freshPhone() })).statusCode);
    }

    expect(codes.slice(0, 6), "a person changing their number is not obstructed").toEqual(
      Array(6).fill(200),
    );
    expect(codes.slice(6), "the seventh change onwards is refused").toEqual([429, 429]);

    // Not a blanket lock on the endpoint: the rest of the profile still edits.
    // A limiter that stopped somebody fixing their name would be a bug wearing
    // this test's clothes.
    expect((await patch(user.cookie, { firstName: "Jane" })).statusCode).toBe(200);

    // And it is PER ACCOUNT — one enumerator must not be able to lock everyone
    // else out of their own profile, which is the shape a global ceiling has.
    const bystander = await asUser(app);
    expect((await patch(bystander.cookie, { phone: freshPhone() })).statusCode).toBe(200);
  });

  it("S9c 200 — re-sending the number already stored is not a change", async () => {
    // A client that PATCHes its whole form on every keystroke would otherwise
    // spend the ceiling without ever moving the number, and the person who did
    // nothing wrong is the one who gets the 429.
    await smsGateway();
    const user = await asUser(app, { phone: freshPhone() });
    const phone = user.user.phone!;

    for (let i = 0; i < 8; i += 1) {
      expect((await patch(user.cookie, { phone })).statusCode).toBe(200);
    }
    // 🔴 And no pending change was opened either (#1086). Without that second
    // clause this scenario passes on a build that treats every re-send as a
    // move: the status would still be 200, the column would still hold the
    // number, and the person would be one SMS poorer per keystroke.
    await expectPersisted("user", { id: user.id }, { phone, pendingPhone: null });
  });

  it("S10 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await patch(undefined, { firstName: "Jane" }), 401);
    expect(envelope.details?.fields, "the guard runs before the schema does").toBeUndefined();
  });

  it("S11 200 — the write's response carries no credential material", async () => {
    const user = await asUser(app, { twoFactorSecret: "SUPER-SECRET-SEED" });
    const res = await patch(user.cookie, { firstName: "Jane" });
    expectNoPii(res.json());
    expect(res.body).not.toContain("SUPER-SECRET-SEED");
    expect(Object.keys(res.json().profile).sort()).toEqual(PROFILE_KEYS);
  });
});
