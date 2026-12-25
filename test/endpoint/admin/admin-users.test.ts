import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The customer record, as an operator administers it (M30 T30.56, #625).
 *
 * Ten endpoints, and almost every one of them answers with somebody's name,
 * address or email. So the classes that carry the weight here are not the
 * happy paths — they are `pii`, asserted at every nesting depth rather than
 * field by field, and the two places where personal data leaves the building:
 * the CSV export, and the erasure.
 *
 * ## What already has a subject-matter file, and is referenced rather than repeated
 *
 * Four of the ten are covered in depth elsewhere, and two tests of one rule
 * disagree the day the rule changes:
 *
 * - the **erasure's** column-by-column scrubbing, derived from
 *   `personal-data.ts` rather than from a list — `test/endpoint/admin/user-erasure.test.ts`;
 * - **listing** somebody's sessions, the rotated chain that stays one session,
 *   and the support visit visible to both sides — `test/endpoint/admin/user-sessions.test.ts`;
 * - **ending** one session or all of them, including following the chain a
 *   customer rotated into — `test/endpoint/admin/user-session-revoke.test.ts`;
 * - the **activity feed**, which is the customer's own feed with the subject
 *   named — `test/endpoint/auth/security-activity.test.ts`.
 *
 * What this file adds for those four is the contract they owe as endpoints
 * regardless of what they do: who is refused, what a missing account answers,
 * and that no response carries credential material at any depth.
 *
 * ## What it tests as a subject
 *
 * The list, the create, the read, the edit and the export — of which `POST
 * /admin/users/` had no test at all, and the export had five shallow ones.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * `notify` is a double AND the instrument, which is why it is hoisted rather
 * than anonymous: the one-time code a registration emails is only observable
 * through it, and S5 of the create block needs a real registration to compare
 * against.
 */
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { bustCurrencyConfigCache } = await import("../../../src/lib/cache/currency-cache.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");
const { setFeature } = await import("../../helpers/features.js");

/** An SMS gateway and the feature: a new number waits for a code that must be able to go (#252). */
async function smsReaches() {
  await setFeature("sms_notifications", true);
  await prisma.notificationChannel.create({
    data: {
      name: "sms-test",
      type: "SMS_TWILIO",
      isActive: true,
      destinationMatch: [],
      config: {},
    },
  });
}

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

type Method = "GET" | "POST" | "PATCH" | "DELETE";

const call = (method: Method, url: string, cookie?: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });

const unique = () => Math.random().toString(36).slice(2, 10);

/** A customer with a name, so a list row and a CSV cell have something in them. */
async function customer(over: Record<string, unknown> = {}) {
  const actor = await asUser(app);
  await prisma.user.update({
    where: { id: actor.id },
    data: { firstName: "Sofia", lastName: "Rossi", ...over },
  });
  return actor;
}

/**
 * A customer with a real SESSION behind their cookie.
 *
 * `asUser` mints an access token straight from the signing key, which is right
 * for almost every test and wrong for these three: there is no `Session` row,
 * so a listing would be empty and a revoke would have nothing to revoke. The
 * pair is issued the way a sign-in issues one.
 */
async function signedInCustomer(userAgent = "Firefox") {
  const person = await customer();
  const pair = await issueTokenPair(app, person.id, { ipAddress: "10.0.0.9", userAgent });
  return { ...person, cookie: `access_token=${pair.accessToken}` };
}

/**
 * The wallet module, switched on with a currency behind it.
 *
 * Both halves are needed and they fail differently: with no `wallet` feature
 * flag `provisionWalletsForUser` returns immediately, and with no default
 * currency `ensureWallet` throws into a `catch` that only logs — so a parity
 * test written without the currency passes by finding nothing on either side.
 */
async function enableWallets() {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyConfigCache();
  await prisma.featureFlag.upsert({
    where: { key: "wallet" },
    update: { enabled: true },
    create: { key: "wallet", enabled: true },
  });
  await bustFeatureStatesCache();
}

/**
 * A customer who signed themselves up, through the real endpoints.
 *
 * Reaching for `provisionWalletsForUser` directly would prove that one function
 * does the same thing twice; the claim in AC 4 is about two ROUTES agreeing, so
 * both sides are driven over HTTP.
 */
async function registerThroughOtp(): Promise<{ id: string; email: string }> {
  const email = `self-${unique()}@example.test`;
  await call("POST", "/auth/otp/request", undefined, { email });
  const code = (
    mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as
      { code?: string } | undefined
  )?.code;
  const verified = await call("POST", "/auth/otp/verify", undefined, { email, code });
  expect(verified.statusCode, `registration failed: ${verified.body.slice(0, 200)}`).toBe(200);
  expect(verified.json().isNewUser).toBe(true);
  return { id: verified.json().user.id, email };
}

const walletShapeFor = async (userId: string) =>
  (await prisma.wallet.findMany({ where: { ownerUserId: userId }, orderBy: { code: "asc" } })).map(
    (w) => ({
      currencyCode: w.currencyCode,
      purpose: w.purpose,
      isDefault: w.isDefault,
      title: w.title,
    }),
  );

describe("GET /admin/users/ — the customer directory", () => {
  it("S1 200 — a row an operator can act on, and nothing they should not hold", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await customer();

    const res = await call("GET", "/admin/users/", admin.cookie);

    expect(res.statusCode).toBe(200);
    const row = res.json().users.find((u: { firstName: string }) => u.firstName === "Sofia");
    expect(row).toMatchObject({ firstName: "Sofia", lastName: "Rossi", status: "ACTIVE" });
    expect(row).toHaveProperty("lastLoginAt");
    // At every depth, not field by field: the existing integration check reads
    // one key, and a leak arriving nested or renamed would pass that.
    expectNoPii(res.json());
  });

  it("S2 200 — the second page continues the first, and `total` counts the whole set", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await Promise.all([customer(), customer(), customer()]);

    const first = await call("GET", "/admin/users/?pageSize=2", admin.cookie);
    const second = await call("GET", "/admin/users/?pageSize=2&page=2", admin.cookie);

    // Four accounts: three customers and the admin doing the looking.
    expect(first.json()).toMatchObject({ total: 4, page: 1, pageSize: 2 });
    expect(first.json().users).toHaveLength(2);
    const ids = [...first.json().users, ...second.json().users].map((u: { id: string }) => u.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("S3 200 — a filter narrows the total as well as the rows", async () => {
    // The property #531 is about: a set trimmed after the slice yields short
    // pages and a `total` that describes a different population from the rows.
    const admin = await asAdmin(app, ["users:manage"]);
    await Promise.all([customer(), customer()]);

    const customers = await call("GET", "/admin/users/?role=CUSTOMER", admin.cookie);

    expect(customers.json().total).toBe(2);
    expect(customers.json().users).toHaveLength(2);
    expect(customers.json().users.every((u: { role: string }) => u.role === "CUSTOMER")).toBe(true);
  });

  it("S4 200 — an erased account has left the directory", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const gone = await customer();

    await call("DELETE", `/admin/users/${gone.id}`, admin.cookie);

    const res = await call("GET", "/admin/users/", admin.cookie);
    expect(res.body).not.toContain(gone.id);
    expect(res.body).not.toContain("Sofia");
  });

  it("S5 403 — an admin without users:manage, and a customer", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await asUser(app);

    expectError(await call("GET", "/admin/users/", weak.cookie), 403, "FORBIDDEN");
    expectError(await call("GET", "/admin/users/", person.cookie), 403, "FORBIDDEN");
  });

  it("S6 401 — no cookie, and a garbage token", async () => {
    expect((await call("GET", "/admin/users/")).statusCode).toBe(401);
    expect((await call("GET", "/admin/users/", "access_token=nope")).statusCode).toBe(401);
  });
});

describe("POST /admin/users/ — opening an account on somebody's behalf", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    email: `made-${unique()}@example.test`,
    firstName: "Made",
    lastName: "ByAnOperator",
    ...over,
  });

  it("S1 201 — the account is written and reads back through the directory", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const payload = body();

    const res = await call("POST", "/admin/users/", admin.cookie, payload);

    expect(res.statusCode).toBe(201);
    const id = res.json().user.id;
    await expectPersisted("user", { id }, { email: payload.email, role: "CUSTOMER" });
    expect((await call("GET", `/admin/users/${id}`, admin.cookie)).json().user).toMatchObject({
      firstName: "Made",
      lastName: "ByAnOperator",
    });
    expectNoPii(res.json());
  });

  it("S2 201 — the address is unverified unless the operator vouches for it", async () => {
    // `emailVerified` defaults to false, and it is the operator asserting they
    // know this address is real. A created account that was verified by default
    // would skip the one step that proves somebody can read the inbox.
    const admin = await asAdmin(app, ["users:manage"]);

    const plain = await call("POST", "/admin/users/", admin.cookie, body());
    const vouched = await call(
      "POST",
      "/admin/users/",
      admin.cookie,
      body({ emailVerified: true }),
    );

    expect(plain.json().user.emailVerifiedAt).toBeNull();
    expect(vouched.json().user.emailVerifiedAt).not.toBeNull();
  });

  it("S3 400 — a field the schema does not know is refused, not quietly dropped", async () => {
    // `additionalProperties: false`. An operator who believes they set a role
    // and silently did not is worse off than one who was told they cannot.
    const admin = await asAdmin(app, ["users:manage"]);

    const withRole = await call("POST", "/admin/users/", admin.cookie, body({ role: "ADMIN" }));
    const badPhone = await call("POST", "/admin/users/", admin.cookie, body({ phone: "12345" }));

    expectValidationError(withRole, "role");
    expectValidationError(badPhone, "phone");
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(1); // only the actor
  });

  it("S4 409 — an email that already belongs to somebody", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const payload = body();
    await call("POST", "/admin/users/", admin.cookie, payload);

    const again = await call("POST", "/admin/users/", admin.cookie, {
      ...payload,
      firstName: "Somebody else",
    });

    expectError(again, 409, "CONFLICT");
    await expectPersisted("user", { email: payload.email }, { firstName: "Made" });
  });

  it("🔴 S5 — an operator-created account is provisioned exactly like a self-registered one (AC 4)", async () => {
    // The criterion is a DIVERGENCE guard, so it is written as a comparison
    // rather than as an expectation: the assertion is that the two paths agree,
    // whatever they agree on. A second registration path added later that
    // forgets the wallet fails here without anybody editing this file.
    //
    // Both are driven end to end. Reaching for the service directly would prove
    // that one function does the same thing twice, which is not the claim.
    await enableWallets();
    const admin = await asAdmin(app, ["users:manage"]);

    const created = await call("POST", "/admin/users/", admin.cookie, body());
    const registered = await registerThroughOtp();

    const byOperator = await walletShapeFor(created.json().user.id);
    const bySelf = await walletShapeFor(registered.id);

    expect(byOperator).toEqual(bySelf);
    // Non-vacuity: `toEqual([])` on both sides would pass while proving that
    // neither path provisions anything, which is the failure this guards.
    expect(byOperator.length).toBeGreaterThan(0);
    expect(byOperator[0]).toMatchObject({ currencyCode: "EUR", purpose: "store_credit" });
  });

  it("S6 403/401 — an admin without users:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "users:manage");

    expectError(await call("POST", "/admin/users/", weak.cookie, body()), 403, "FORBIDDEN");
    expect((await call("POST", "/admin/users/", undefined, body())).statusCode).toBe(401);
    expect(await prisma.user.count({ where: { firstName: "Made" } })).toBe(0);
  });
});

describe("GET /admin/users/{id} — one customer's record", () => {
  it("S1 200 — the detail an operator opens, with its counts and addresses", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    await prisma.address.create({
      data: {
        userId: person.id,
        firstName: "Sofia",
        lastName: "Rossi",
        address1: "Via Roma 1",
        city: "Milano",
        zip: "20100",
        countryCode: "IT",
        isDefault: true,
      },
    });

    const res = await call("GET", `/admin/users/${person.id}`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({
      id: person.id,
      firstName: "Sofia",
      counts: { addresses: 1, submissions: 0 },
    });
    expect(res.json().user.addresses).toHaveLength(1);
  });

  it("🔴 S2 — no credential material anywhere in the body, addresses included (AC 2)", async () => {
    // The nesting is the point. `user` is safe at the top level and the
    // addresses hanging off it are a second object nobody re-checks.
    //
    // 🔴 What this test is really watching, learned by breaking it: the guard
    // is the RESPONSE SCHEMA, not the mapper. Making `toAdminUserDetail`
    // return `passwordHash` left this green, because Fastify serialises through
    // `adminUserResponseSchema` and drops what the schema does not declare;
    // adding the property to the schema too turned it red at once, naming
    // `body.user.passwordHash`.
    //
    // So this is a spot check on one schema, and the guarantee across the other
    // 748 rests on each of them having been written correctly, with no sweep.
    // Filed as #815, where the conformance suite is the place it belongs.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();

    const res = await call("GET", `/admin/users/${person.id}`, admin.cookie);

    expectNoPii(res.json());
    expect(res.body).not.toContain("$argon2");
  });

  it("S3 404 — an id nobody has, and an id that has been erased", async () => {
    // The same answer for both, deliberately: an erased account that answered
    // differently from an absent one would confirm the person had existed.
    const admin = await asAdmin(app, ["users:manage"]);
    const gone = await customer();
    await call("DELETE", `/admin/users/${gone.id}`, admin.cookie);

    expectError(await call("GET", "/admin/users/usr_nobody", admin.cookie), 404, "NOT_FOUND");
    expectError(await call("GET", `/admin/users/${gone.id}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S4 403/401 — an admin without users:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await customer();

    expectError(await call("GET", `/admin/users/${person.id}`, weak.cookie), 403, "FORBIDDEN");
    expect((await call("GET", `/admin/users/${person.id}`)).statusCode).toBe(401);
  });
});

describe("PATCH /admin/users/{id} — correcting a record", () => {
  it("S1 200 — the change is persisted, reads back, and leaves an audit row", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();

    const res = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
      firstName: "Sofía",
      preferredLocale: "fa",
      marketingConsent: true,
    });

    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "user",
      { id: person.id },
      { firstName: "Sofía", locale: "fa", marketingConsent: true },
    );
    const audit = await prisma.auditLog.findMany({ where: { targetType: "user" } });
    expect(audit.map((a) => a.action)).toContain("user.update");
    expect(audit[0]).toMatchObject({ targetId: person.id, actorId: admin.id });
  });

  it("S1b 200 🔒 — a number the operator moves waits for its code, the old one keeps its mark; one repeated changes nothing (F-069, #252)", async () => {
    await smsReaches();
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    const proved = new Date("2026-01-01T00:00:00.000Z");
    await prisma.user.update({
      where: { id: person.id },
      data: { phone: "+393331112233", phoneVerifiedAt: proved },
    });

    // The same number, sent back with the form: nothing moved, nothing is lost.
    await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
      firstName: "Sofía",
      phone: "+393331112233",
    });
    await expectPersisted("user", { id: person.id }, { phoneVerifiedAt: proved });

    // A new number was proved by nobody, so it is not the account's until its code is
    // entered (#252): the old number keeps its place and its mark.
    const moved = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
      phone: "+393334445566",
    });
    expect(moved.statusCode, moved.body.slice(0, 200)).toBe(200);
    await expectPersisted(
      "user",
      { id: person.id },
      { phone: "+393331112233", phoneVerifiedAt: proved, pendingPhone: "+393334445566" },
    );
  });

  it("S1c 200 🔒 — removing a number is written at once, tells the person and logs from where (F-068)", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    await prisma.user.update({ where: { id: person.id }, data: { phone: "+393337778899" } });

    const res = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, { phone: null });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted("user", { id: person.id }, { phone: null });

    const told = mockNotify.notify.mock.calls.filter(
      ([event]) => event === "account.phone_changed_by_support",
    );
    expect(told).toHaveLength(1);
    expect(told[0]![1]).toMatchObject({ newPhone: "" });
    const audit = await prisma.auditLog.findFirst({
      where: { targetId: person.id, action: "user.phone_change" },
    });
    expect(audit).toMatchObject({
      actorId: admin.id,
      metadata: { from: "+393337778899", to: null },
    });

    // A name correction moves no number, and tells nobody anything.
    mockNotify.notify.mockClear();
    await call("PATCH", `/admin/users/${person.id}`, admin.cookie, { firstName: "Sofía" });
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("S1d 429 🔒 — one account's number moves at most six times an hour (F-068)", async () => {
    await smsReaches();
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    const statuses: number[] = [];
    for (let n = 0; n < 7; n += 1) {
      const res = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
        phone: `+39333000110${n}`,
      });
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);
    // The last change support asked for is the pending one (#252).
    await expectPersisted("user", { id: person.id }, { pendingPhone: "+393330001105" });
  });

  it("🔴 S2 400 — an email in the body is REFUSED, not quietly ignored", async () => {
    // The email has its own endpoint because changing it re-opens verification.
    // A profile PATCH that accepted the field and dropped it would leave an
    // operator believing they had moved somebody's address, and the row is what
    // proves which of the two happened.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    const before = await prisma.user.findUnique({ where: { id: person.id } });

    const res = await call("PATCH", `/admin/users/${person.id}`, admin.cookie, {
      email: "moved@example.test",
    });

    expectValidationError(res, "email");
    await expectPersisted("user", { id: person.id }, { email: before!.email });
  });

  it("S3 404 — an unknown id, and an erased one, change nothing", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const gone = await customer();
    await call("DELETE", `/admin/users/${gone.id}`, admin.cookie);

    expectError(
      await call("PATCH", "/admin/users/usr_nobody", admin.cookie, { firstName: "X" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await call("PATCH", `/admin/users/${gone.id}`, admin.cookie, { firstName: "X" }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.user.count({ where: { firstName: "X" } })).toBe(0);
  });

  it("S4 403/401 — an admin without users:manage, and no session, and the record survives", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await customer();

    expectError(
      await call("PATCH", `/admin/users/${person.id}`, weak.cookie, { firstName: "X" }),
      403,
      "FORBIDDEN",
    );
    expect(
      (await call("PATCH", `/admin/users/${person.id}`, undefined, { firstName: "X" })).statusCode,
    ).toBe(401);
    await expectPersisted("user", { id: person.id }, { firstName: "Sofia" });
  });
});

describe("DELETE /admin/users/{id} — the erasure", () => {
  /**
   * What the erasure REMOVES — column by column, derived from
   * `personal-data.ts` rather than from a list, including what it deliberately
   * retains — is `test/endpoint/admin/user-erasure.test.ts`. What is asserted
   * here is the half an operator sees: afterwards, is the person gone, and can
   * they still get in?
   */

  it("🔴 S1 204 — the account becomes a tombstone and the person cannot get back in (AC 1)", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    expect((await call("GET", "/auth/me", person.cookie)).statusCode).toBe(200);

    const res = await call("DELETE", `/admin/users/${person.id}`, admin.cookie);

    expect(res.statusCode).toBe(204);
    // A live session, held from before the erasure, stops working — the check
    // that matters, because a scrubbed row with a working cookie would be an
    // erasure in the database and not in the product.
    expect((await call("GET", "/auth/me", person.cookie)).statusCode).toBe(401);
    const row = await prisma.user.findUnique({ where: { id: person.id } });
    expect(row).toMatchObject({ status: "DISABLED", firstName: null, passwordHash: null });
    expect(row?.email).toBe(`deleted+${person.id}@deleted.invalid`);
    expect(row?.deletedAt).not.toBeNull();
  });

  it("S2 404 — erasing the same account twice, and an id nobody has", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();

    expect((await call("DELETE", `/admin/users/${person.id}`, admin.cookie)).statusCode).toBe(204);
    expectError(await call("DELETE", `/admin/users/${person.id}`, admin.cookie), 404, "NOT_FOUND");
    expectError(await call("DELETE", "/admin/users/usr_nobody", admin.cookie), 404, "NOT_FOUND");
  });

  it("S3 409 — an operator cannot erase their own account", async () => {
    // Not a courtesy. The erasure disables the row, so an operator who ran it
    // on themselves would be locked out mid-action with nothing to undo it.
    const admin = await asAdmin(app, ["users:manage"]);

    expectError(await call("DELETE", `/admin/users/${admin.id}`, admin.cookie), 409, "CONFLICT");
    await expectPersisted("user", { id: admin.id }, { status: "ACTIVE" });
  });

  it("S4 — the erasure is audited against the operator who ran it", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();

    await call("DELETE", `/admin/users/${person.id}`, admin.cookie);

    const audit = await prisma.auditLog.findMany({ where: { action: "user.delete" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ targetId: person.id, actorId: admin.id });
  });

  it("S5 403/401 — an admin without users:manage, and no session, and the account survives", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await customer();

    expectError(await call("DELETE", `/admin/users/${person.id}`, weak.cookie), 403, "FORBIDDEN");
    expect((await call("DELETE", `/admin/users/${person.id}`)).statusCode).toBe(401);
    await expectPersisted("user", { id: person.id }, { firstName: "Sofia", status: "ACTIVE" });
  });
});

describe("GET /admin/users/{id}/activity — what has happened to this account", () => {
  /**
   * The feed itself — that it is the customer's own composition with the
   * subject named, that the read is audited, and that it carries no email
   * address — is `test/endpoint/auth/security-activity.test.ts`.
   */

  it("S1 200 — a page, with the subject named as an actor rather than an id", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();

    const res = await call("GET", `/admin/users/${person.id}/activity`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ page: 1, pageSize: 20, total: 0 });
    expect(res.json().user).toMatchObject({ id: person.id, deleted: false });
    expectNoPii(res.json());
  });

  it("S2 404/403/401 — an unknown account, a weak admin, and no session", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const weak = await asAdminWithout(app, "users:manage");
    const person = await customer();

    expectError(await call("GET", "/admin/users/usr_nobody/activity", admin.cookie), 404);
    expectError(await call("GET", `/admin/users/${person.id}/activity`, weak.cookie), 403);
    expect((await call("GET", `/admin/users/${person.id}/activity`)).statusCode).toBe(401);
  });
});

describe("GET /admin/users/{id}/sessions — where somebody is signed in", () => {
  /**
   * The listing's substance — a rotated chain counted as one session, a support
   * visit visible to both sides, the audited read — is
   * `test/endpoint/admin/user-sessions.test.ts`.
   */

  it("🔴 S1 200 — a session row names the device, never the token (AC 2)", async () => {
    // The one response in this bundle that is ABOUT credentials. A row carries
    // enough to recognise a device and end it; the token that would let the
    // reader BE that device is what must not be there, at any depth.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("GET", `/admin/users/${person.id}/sessions`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().sessions).toHaveLength(1);
    expect(res.json().sessions[0]).toMatchObject({ kind: "device" });
    expectNoPii(res.json());
  });

  it("S2 404/403/401 — an unknown account, a weak admin, and no session", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const weak = await asAdminWithout(app, "users:manage");
    const person = await customer();

    expectError(await call("GET", "/admin/users/usr_nobody/sessions", admin.cookie), 404);
    expectError(await call("GET", `/admin/users/${person.id}/sessions`, weak.cookie), 403);
    expect((await call("GET", `/admin/users/${person.id}/sessions`)).statusCode).toBe(401);
  });
});

describe("DELETE /admin/users/{id}/sessions/{sessionId} — ending one of them", () => {
  /**
   * Ending it, telling the customer, auditing it against the operator, and
   * following a rotated chain are `test/endpoint/admin/user-session-revoke.test.ts`.
   */

  // A "session" in the product is a refresh-token CHAIN, and the row is the
  // token. That is the distinction `user-sessions.test.ts` exists to defend —
  // a rotation must stay one session — and it is why the id in the path is a
  // `RefreshToken` id rather than a session table's.
  const oneSessionOf = async (userId: string) =>
    (await prisma.refreshToken.findFirstOrThrow({ where: { userId } })).id;

  it("S1 200 — the session leaves the listing, and the answer says whose it was", async () => {
    // 200 with a body rather than 204: the operator needs to be told which
    // account they just signed out, because the confirmation is what they read
    // back to the person on the phone.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const sessionId = await oneSessionOf(person.id);

    const res = await call(
      "DELETE",
      `/admin/users/${person.id}/sessions/${sessionId}`,
      admin.cookie,
    );

    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ id: person.id });
    expect(
      (await call("GET", `/admin/users/${person.id}/sessions`, admin.cookie)).json().sessions,
    ).toEqual([]);
    expect(await prisma.refreshToken.count({ where: { id: sessionId, revokedAt: null } })).toBe(0);
  });

  it("S2 404 — a session id that is not this account's", async () => {
    // 404 rather than 403, so a session id cannot be tested against an account
    // it does not belong to and have the difference reported back.
    const admin = await asAdmin(app, ["users:manage"]);
    const mine = await signedInCustomer();
    const theirs = await signedInCustomer("Safari");
    const hers = await oneSessionOf(theirs.id);

    expectError(
      await call("DELETE", `/admin/users/${mine.id}/sessions/${hers}`, admin.cookie),
      404,
    );
    expect(await prisma.refreshToken.count({ where: { id: hers, revokedAt: null } })).toBe(1);
  });

  it("S3 403/401 — an admin without users:manage, and no session, and it survives", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();
    const sessionId = await oneSessionOf(person.id);

    expectError(
      await call("DELETE", `/admin/users/${person.id}/sessions/${sessionId}`, weak.cookie),
      403,
    );
    expect(
      (await call("DELETE", `/admin/users/${person.id}/sessions/${sessionId}`)).statusCode,
    ).toBe(401);
    expect(await prisma.refreshToken.count({ where: { id: sessionId, revokedAt: null } })).toBe(1);
  });
});

describe("POST /admin/users/{id}/sessions/revoke-all — ending all of them", () => {
  it("S1 200 — every session ends, and the answer says how many", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("POST", `/admin/users/${person.id}/sessions/revoke-all`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().revoked).toBeGreaterThan(0);
    expect(await prisma.refreshToken.count({ where: { userId: person.id, revokedAt: null } })).toBe(
      0,
    );
  });

  it("S2 404 — an account that does not exist", async () => {
    const admin = await asAdmin(app, ["users:manage"]);

    expectError(
      await call("POST", "/admin/users/usr_nobody/sessions/revoke-all", admin.cookie),
      404,
    );
  });

  it("S3 403/401 — an admin without users:manage, and no session, and they stay signed in", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();

    expectError(
      await call("POST", `/admin/users/${person.id}/sessions/revoke-all`, weak.cookie),
      403,
    );
    expect((await call("POST", `/admin/users/${person.id}/sessions/revoke-all`)).statusCode).toBe(
      401,
    );
    expect((await call("GET", "/auth/me", person.cookie)).statusCode).toBe(200);
  });
});

describe("GET /admin/users/export — the whole directory as a file", () => {
  const exportCsv = async (cookie: string, query = "") =>
    call("GET", `/admin/users/export${query}`, cookie);

  it("S1 200 — a CSV attachment with a header row and one row per account", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await customer();

    const res = await exportCsv(admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain('filename="users.csv"');
    const lines = res.body.trim().split("\r\n");
    // The file opens with a UTF-8 BOM (#955): the export moved onto the writer
    // in `lib/spreadsheet`, and that writer emits one for the reason its own
    // header gives — Excel reads a CSV in the system code page without it,
    // which turns every Persian name into mojibake on a double-click.
    expect(res.body.startsWith("\uFEFF"), "the CSV should open with a UTF-8 BOM").toBe(true);
    expect(lines[0]?.replace(/^\uFEFF/, "")).toBe(
      "id,email,firstName,lastName,role,status,emailVerified,addresses,submissions,createdAt,phone",
    );
    expect(lines).toHaveLength(3); // header + the customer + the admin looking
  });

  it("S2 — a separator inside a cell is quoted, so the columns do not shift (AC 3)", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    await customer({ lastName: 'Rossi,"Sofia"' });

    const body = (await exportCsv(admin.cookie)).body;

    // RFC-4180: wrapped in quotes, with internal quotes doubled.
    expect(body).toContain('"Rossi,""Sofia"""');
  });

  it("S3 — a formula-leading name is neutralised on the way out (AC 3, #955)", async () => {
    // A spreadsheet treats a cell beginning `=`, `+`, `-` or `@` as an
    // expression the moment somebody double-clicks the download — so the attack
    // is not on this server, it is on the operator's machine, after the data
    // has left. `firstName` is `maxLength: 100` with no pattern, set by the
    // customer themselves at registration.
    //
    // This scenario used to record the opposite, "reaches the file
    // unneutralised", written to the behaviour that existed so the fix would
    // land loudly. It landed: the export builds through `toCsvDocument`, which
    // renders every cell through the same `neutralise` the streaming writer
    // uses, and the escape is the REVERSIBLE apostrophe rather than the usual
    // one-way prefix — `formula-guard.ts` says why.
    const admin = await asAdmin(app, ["users:manage"]);
    await customer({ firstName: "=cmd|'/c calc'!A0" });

    const body = (await exportCsv(admin.cookie)).body;

    // Quoted because it contains a comma, and neutralised inside the quotes.
    expect(body).toContain("'=cmd|'/c calc'!A0");
    // And the raw formula does not appear at the start of any cell.
    for (const line of body.split("\r\n")) {
      for (const cell of line.split(",")) {
        expect(/^"?[=+@\t\r]/.test(cell), `a cell still opens with a formula leader: ${cell}`).toBe(
          false,
        );
      }
    }
  });

  it("🔴 S4 — no password or token material in the file, at any column (AC 2)", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();
    await prisma.user.update({
      where: { id: person.id },
      data: { passwordHash: "$argon2id$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA" },
    });

    const body = (await exportCsv(admin.cookie)).body;

    expect(body).not.toContain("$argon2");
    for (const forbidden of ["passwordHash", "twoFactorSecret", "recoveryCodes", "tokenHash"]) {
      expect(body).not.toContain(forbidden);
    }
  });

  it("S5 — the same filters as the list, and erased accounts are absent", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const kept = await customer();
    const gone = await customer();
    await call("DELETE", `/admin/users/${gone.id}`, admin.cookie);

    const filtered = (await exportCsv(admin.cookie, "?role=CUSTOMER")).body;

    expect(filtered).toContain(kept.id);
    expect(filtered).not.toContain(gone.id);
    expect(filtered).not.toContain(admin.email);
  });

  it("S6 — downloading every customer is audited, with how much was taken (#814)", async () => {
    // 🔴 Listing ONE person's sessions is audited, and the test next door says
    // why: knowing where somebody is signed in should leave a trace. This
    // endpoint handed over every account's name and email in one request and
    // recorded nothing — the largest disclosure the panel can perform was the
    // only one with no record that it happened.
    //
    // The COUNT is asserted, not just the row. "Somebody took an export" and
    // "somebody took 3 of the 3 accounts in this instance" answer different
    // questions, and only the second one is any use to whoever reads the log
    // afterwards.
    const admin = await asAdmin(app, ["users:manage"]);
    await customer();
    await customer();

    await exportCsv(admin.cookie);

    const rows = await prisma.auditLog.findMany({ where: { action: "bulk_export.taken" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: admin.id,
      targetType: "bulk_export",
      targetId: "users",
    });
    // Two customers plus the admin performing the export: the file is every
    // account, which is the point of the entry.
    expect(rows[0]?.metadata).toMatchObject({ rowCount: 3, includesPersonal: true, filters: {} });
  });

  it("S6b — the FILTER is recorded, so a narrow export does not read as a total one", async () => {
    // Without it the entry cannot tell "took the whole customer list" from
    // "took the two accounts matching a search", and those are different acts.
    // Recorded as the supplied filters only, so an unfiltered export reads as
    // `{}` rather than as a row of nulls somebody has to squint at.
    const admin = await asAdmin(app, ["users:manage"]);
    await customer({ status: "DISABLED" });
    await customer();

    await exportCsv(admin.cookie, "?status=DISABLED");

    const [row] = await prisma.auditLog.findMany({ where: { action: "bulk_export.taken" } });
    expect(row?.metadata).toMatchObject({ rowCount: 1, filters: { status: "DISABLED" } });
  });

  it("S6c — the record carries no value out of the rows it audited", async () => {
    // An audit log holding a slice of the export would be a second copy of the
    // thing it audits, readable by everybody who may read the log. The M42
    // transfer entries state this rule; this is it asserted.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await customer();

    await exportCsv(admin.cookie);

    const [row] = await prisma.auditLog.findMany({ where: { action: "bulk_export.taken" } });
    expect(JSON.stringify(row?.metadata)).not.toContain(person.email);
    expect(JSON.stringify(row?.metadata)).not.toContain(person.id);
  });

  it("🔴 S7 — the route carries the metered ceiling, not the deployment default", async () => {
    // `GET /admin/users/export` is declared metered in `rate-limit-tiers.ts`
    // with the reason "streams the user table" — 30 an hour per actor, where an
    // ordinary admin read gets the deployment number. That ceiling is the
    // sustained half of the same argument #814 makes about the audit: this is
    // the largest disclosure the panel can perform, so it is bounded even for
    // somebody entitled to it.
    //
    // Read from the header rather than by spending the allowance, on the
    // push-devices precedent: the limiter's state is not reset between tests,
    // so tripping it here would leave every later scenario in this file sharing
    // an exhausted budget. `x-ratelimit-limit` is the per-ROUTE number, so a
    // route that had fallen back to the deployment ceiling would report the
    // raised RATE_LIMIT_MAX the suite sets, not 30.
    const admin = await asAdmin(app, ["users:manage"]);

    const res = await exportCsv(admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.headers["x-ratelimit-limit"]).toBe("30");
  });

  it("S8 403/401 — an admin without users:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await asUser(app);

    expectError(await exportCsv(weak.cookie), 403, "FORBIDDEN");
    expectError(await exportCsv(person.cookie), 403, "FORBIDDEN");
    expect((await call("GET", "/admin/users/export")).statusCode).toBe(401);
  });
});
