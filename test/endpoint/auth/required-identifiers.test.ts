import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Which identifiers an account must have is the instance's setting (M80 T80.16).
 *
 * "In different scenarios the email may be required, or the mobile number, or
 * both. A project may not need to collect an email at all." Until this task the
 * schema answered for every instance: `users.email` was NOT NULL.
 *
 * What is asserted is the rule at each door that makes or edits an account, and
 * that an account WITHOUT an email is an ordinary account everywhere it is
 * read: listed, searched, exported, erased, written to.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { asCookieUser } = await import("../../helpers/step-up.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_IDENTIFIERS_KEY,
  AUTH_METHODS_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
  requiredIdentifiers,
} = await import("../../../src/services/settings/auth-settings.js");
const { assertDoorMayCreateBy, missingIdentifiers } =
  await import("../../../src/services/auth/required-identifiers.js");
const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");
const { whereForSubject } = await import("../../../src/services/privacy/erasure.service.js");
const { notify } = await import("../../../src/services/notifications/notify.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");
const { findRecipientProfilesByEmails } =
  await import("../../../src/repositories/user/user.repository.js");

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

async function setAuth(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
  });
}
const require_ = (value: string) => setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, value);

let counter = 0;
/** A fresh E.164 number: `User.phone` is unique. */
const phone = () => `+39340${String(1_000_000 + ++counter)}`;
const email = () => `person-${++counter}@example.com`;

async function operator() {
  const actor = await asAdmin(app);
  const headers = { cookie: actor.cookie };
  return {
    actor,
    create: (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/admin/users", headers, payload }),
    edit: (id: string, payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url: `/admin/users/${id}`, headers, payload }),
    setEmail: (id: string, value: string | null) =>
      app.inject({
        method: "PATCH",
        url: `/admin/users/${id}/email`,
        headers,
        payload: { email: value },
      }),
    get: (url: string) => app.inject({ method: "GET", url, headers }),
    remove: (id: string) => app.inject({ method: "DELETE", url: `/admin/users/${id}`, headers }),
  };
}

const keyOf = (res: { json(): unknown }) =>
  (res.json() as { error: { key?: string; messageKey?: string } }).error;

describe("GET /auth/config — which identifiers an account must have", () => {
  it("defaults to an email, and an unreadable value is the default rather than nothing", async () => {
    expect(await requiredIdentifiers()).toEqual(["email"]);
    await require_("carrier-pigeon");
    expect(await requiredIdentifiers()).toEqual(["email"]);
    await require_("phone, email");
    expect(await requiredIdentifiers()).toEqual(["phone", "email"]);
  });

  it("is what a sign-up screen is told", async () => {
    const before = await app.inject({ method: "GET", url: "/auth/config" });
    expect(before.json().requiredIdentifiers).toEqual(["email"]);
    await require_("phone");
    const after = await app.inject({ method: "GET", url: "/auth/config" });
    expect(after.json().requiredIdentifiers).toEqual(["phone"]);
  });

  it("names what an account lacks, and nothing it has", () => {
    expect(missingIdentifiers(["email", "phone"], { email: "a@b.co", phone: null })).toEqual([
      "phone",
    ]);
    expect(missingIdentifiers(["phone"], { email: null, phone: "+393401234567" })).toEqual([]);
  });
});

describe("POST /admin/users/ — an operator's door is handed the whole account (AC1–AC3)", () => {
  it("by default refuses an account with no email, by its own key", async () => {
    const admin = await operator();
    const refused = await admin.create({ phone: phone() });
    expect(refused.statusCode).toBe(422);
    expect(JSON.stringify(keyOf(refused))).toContain("account.email_required");
    expect(await prisma.user.count({ where: { email: null } })).toBe(0);

    expect((await admin.create({ email: email() })).statusCode).toBe(201);
  });

  it("makes an account with a phone and no email where the instance requires a phone", async () => {
    await require_("phone");
    const admin = await operator();

    const number = phone();
    const created = await admin.create({ phone: number, firstName: "Sara" });
    expect(created.statusCode).toBe(201);
    expect(created.json().user).toMatchObject({ email: null, phone: number });

    const refused = await admin.create({ email: email() });
    expect(refused.statusCode).toBe(422);
    expect(JSON.stringify(keyOf(refused))).toContain("account.phone_required");
  });

  it("needs both where both are required", async () => {
    await require_("email,phone");
    const admin = await operator();

    const noPhone = await admin.create({ email: email() });
    expect(JSON.stringify(keyOf(noPhone))).toContain("account.phone_required");
    const noEmail = await admin.create({ phone: phone() });
    expect(JSON.stringify(keyOf(noEmail))).toContain("account.email_required");
    expect((await admin.create({ email: email(), phone: phone() })).statusCode).toBe(201);
  });

  it("admits two accounts without an email: the unique index is over the ones that have one (AC7)", async () => {
    await require_("phone");
    const admin = await operator();
    expect((await admin.create({ phone: phone() })).statusCode).toBe(201);
    expect((await admin.create({ phone: phone() })).statusCode).toBe(201);
    expect(await prisma.user.count({ where: { email: null } })).toBe(2);
  });
});

describe("a self-service door proves one identifier", () => {
  it("makes an account by the identifier it proved only where the instance requires that one", async () => {
    await expect(assertDoorMayCreateBy("email")).resolves.toBeUndefined();
    await expect(assertDoorMayCreateBy("phone")).rejects.toMatchObject({
      messageKey: "account.email_required",
    });

    await require_("phone");
    await expect(assertDoorMayCreateBy("phone")).resolves.toBeUndefined();
    await expect(assertDoorMayCreateBy("email")).rejects.toMatchObject({
      messageKey: "account.phone_required",
    });

    // Both: either door may begin the account, and the profile says what is left.
    await require_("email,phone");
    await expect(assertDoorMayCreateBy("email")).resolves.toBeUndefined();
    await expect(assertDoorMayCreateBy("phone")).resolves.toBeUndefined();
  });
});

describe("PATCH /admin/users/{id}/email — an identifier is removed only while the account is still allowed (AC5)", () => {
  it("refuses to remove the email an instance requires", async () => {
    const admin = await operator();
    const customer = await asUser(app, { phone: phone() });
    const refused = await admin.setEmail(customer.id, null);
    expect(refused.statusCode).toBe(422);
    expect(JSON.stringify(keyOf(refused))).toContain("account.email_required");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).email).toBe(
      customer.email,
    );
  });

  it("removes it where a phone is what is required, and then keeps the phone", async () => {
    await require_("phone");
    const admin = await operator();
    const customer = await asUser(app, { phone: phone() });

    const removed = await admin.setEmail(customer.id, null);
    expect(removed.statusCode).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: customer.id } });
    expect(row).toMatchObject({ email: null, emailVerifiedAt: null });

    const refused = await admin.edit(customer.id, { phone: null });
    expect(refused.statusCode).toBe(422);
    expect(JSON.stringify(keyOf(refused))).toContain("account.phone_required");
  });

  it("never leaves an account with neither, whatever is required", async () => {
    // Email is required and present; the phone is the only other thing it has.
    const admin = await operator();
    const customer = await asUser(app, { phone: phone() });
    expect((await admin.edit(customer.id, { phone: null })).statusCode).toBe(200);

    // And the account holder's own door obeys the same rule.
    await require_("phone");
    const other = await asUser(app, { phone: phone() });
    const own = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, other.cookie),
      payload: { phone: null },
    });
    expect(own.statusCode).toBe(422);
    expect(JSON.stringify(keyOf(own))).toContain("account.phone_required");
  });
});

describe("GET /me/profile — tightening the setting breaks nobody (AC6)", () => {
  it("still serves an account made before, and says what it lacks", async () => {
    const customer = await asUser(app);
    await require_("email,phone");

    const profile = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: customer.cookie },
    });
    expect(profile.statusCode).toBe(200);
    expect(profile.json().profile).toMatchObject({
      email: customer.email,
      missingIdentifiers: ["phone"],
    });
  });
});

describe("an account without an email is an ordinary account (AC4)", () => {
  async function phoneOnly(extra: Record<string, unknown> = {}) {
    const number = phone();
    const row = await prisma.user.create({
      data: { phone: number, phoneVerifiedAt: new Date(), firstName: "Sara", ...extra },
    });
    return {
      id: row.id,
      phone: number,
      cookie: `access_token=${app.jwt.sign({ userId: row.id })}`,
    };
  }

  it("signs in by its phone where the instance offers a password and accepts a phone", async () => {
    await require_("phone");
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
    const password = "a-perfectly-good-passphrase";
    const account = await phoneOnly({ passwordHash: await hashPassword(password) });

    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: account.phone, password },
    });
    expect(res.statusCode).toBe(200);
    // The attempt is on the ledger under the name the account is known by.
    expect(await prisma.loginAttempt.count({ where: { userId: account.id, success: true } })).toBe(
      1,
    );
  });

  it("reads its own profile, with a null email and nothing missing", async () => {
    await require_("phone");
    const account = await phoneOnly();
    const res = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: account.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({
      email: null,
      phone: account.phone,
      missingIdentifiers: [],
    });
  });

  it("is listed, read, searched and exported by an operator", async () => {
    await require_("phone");
    const admin = await operator();
    const account = await phoneOnly();

    const list = await admin.get("/admin/users");
    expect(list.statusCode).toBe(200);
    const listed = (list.json().users as Array<{ id: string; email: string | null }>).find(
      (user) => user.id === account.id,
    );
    expect(listed).toMatchObject({ email: null });

    const detail = await admin.get(`/admin/users/${account.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().user).toMatchObject({ email: null, phone: account.phone });

    const search = await admin.get(`/admin/users?q=${encodeURIComponent(account.phone)}`);
    expect(search.statusCode).toBe(200);

    const exported = await admin.get("/admin/users/export");
    expect(exported.statusCode).toBe(200);
    // An empty cell, not the word "null" and not a placeholder address.
    expect(exported.body).toContain(`${account.id},,Sara`);
  });

  it("is exported without reaching anybody else's records", async () => {
    const account = await phoneOnly();
    // A record with an address and no account: it belongs to whoever holds the
    // address, which is not somebody who has none.
    await prisma.newsletterSubscriber.create({
      data: { email: "stranger@example.com", consentStatus: "SUBSCRIBED", source: "FOOTER" },
    });

    const bundle = await buildExportBundle(account.id);
    expect(bundle.subject).toEqual({ id: account.id, email: null });
    expect(JSON.stringify(bundle)).not.toContain("stranger@example.com");
  });

  it("is found for erasure by its account and never by an empty address", () => {
    const subject = { id: "user_1", email: null, verifiedEmail: null };
    // An address-keyed model: with no address there is nothing to match, and
    // `{ email: null }` would have matched every row that has none.
    expect(whereForSubject("DownloadGrant", subject)).toEqual({ email: { in: [] } });
    const delivery = JSON.stringify(whereForSubject("NotificationDelivery", subject));
    expect(delivery).toContain("user_1");
    expect(delivery).not.toContain("null");
  });

  it("is erased, and the next account without an email is untouched", async () => {
    await require_("phone");
    const admin = await operator();
    const gone = await phoneOnly();
    const kept = await phoneOnly();

    expect((await admin.remove(gone.id)).statusCode).toBeLessThan(300);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: gone.id } })).deletedAt,
    ).not.toBeNull();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: kept.id } })).toMatchObject({
      deletedAt: null,
      phone: kept.phone,
    });
  });

  it("is written to on its phone, and what cannot reach it is skipped rather than failed", async () => {
    const account = await phoneOnly();

    // The one lookup a send makes finds the account by the address it has.
    const profiles = await findRecipientProfilesByEmails([account.phone]);
    expect(profiles.get(account.phone)?.id).toBe(account.id);

    // Only an email channel exists, and this account has no email address.
    await syncNotificationEvents(prisma);
    await prisma.notificationChannel.create({
      data: {
        name: "smtp",
        type: "EMAIL_SMTP",
        isActive: true,
        isDefault: true,
        destinationMatch: [],
        config: { host: "h", port: 587, user: "u", password: "enc", fromEmail: "f@x.co" },
      },
    });
    await notify("account.welcome", { firstName: "Sara" }, { user: account.phone });
    const rows = await prisma.notificationDelivery.findMany({
      select: { status: true, channelKind: true, recipient: true, error: true },
    });
    // Recorded with its reason: "why did this never arrive" has an answer.
    expect(rows).toEqual([
      {
        status: "SKIPPED",
        channelKind: "email",
        recipient: account.phone,
        error: "no email address for the email kind",
      },
    ]);
  });
});

describe("the published contract (AC8)", () => {
  it("declares a user's email as a string or null wherever a user is returned", () => {
    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const emailOf = (path: string, method: string, status: string, ...into: string[]) => {
      let node = (
        spec.paths[path]![method]!.responses[status] as {
          content: { "application/json": { schema: Record<string, unknown> } };
        }
      ).content["application/json"].schema;
      for (const key of into) {
        node = (node.properties as Record<string, Record<string, unknown>>)[key]!;
        if (node.items) node = node.items as Record<string, unknown>;
      }
      return [...(node.properties as Record<string, { type: string[] }>).email!.type].sort();
    };

    expect(emailOf("/admin/users/", "get", "200", "users")).toEqual(["null", "string"]);
    expect(emailOf("/admin/me", "get", "200")).toEqual(["null", "string"]);
    expect(emailOf("/me/profile", "get", "200", "profile")).toEqual(["null", "string"]);
  });
});
