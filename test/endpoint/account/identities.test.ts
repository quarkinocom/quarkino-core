import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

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
const { asAdmin, asAdminWithCapability, asAdminWithout, asUser } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { asCookieUser } = await import("../../helpers/step-up.js");
const { identityApi } = await import("../../../src/modules/kernel/public/identities.js");
const { fixtureMessengerModule, MESSENGER, PARTNER } =
  await import("../../fixtures/modules/fixture-messenger/module.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
} = await import("../../../src/services/settings/auth-settings.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");

/**
 * A person's outside identities, read and removed by the person
 * (`/me/identities`), read by an operator (the user detail, the list, the
 * search), and what an account that started from one says of itself (M81
 * T81.11). The identities are made the way a messenger's module would make
 * them: through `identityApi`, by a fixture module that declares the providers.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [fixtureMessengerModule] });
  await app.ready();
}, 60_000);
afterAll(async () => app.close());

async function setAuth(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
  });
}

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await setAuth(AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY, MESSENGER.key);
});

let sequence = 0;
const subject = () => `chat-${process.pid}-${++sequence}`;
const from = () => `10.82.${Math.floor(++sequence / 250)}.${sequence % 250}`;

/** Somebody who came in through the messenger, signed in the way its link signs them in. */
async function arrival(): Promise<{ id: string; cookie: string; subject: string }> {
  const id = subject();
  const { userId } = await identityApi.signIn({ provider: MESSENGER.key, subject: id });
  const { code } = await identityApi.createSessionHandoff(userId);
  const res = await app.inject({
    method: "POST",
    url: "/auth/handoff",
    payload: { code },
    remoteAddress: from(),
  });
  expect(res.statusCode, res.body).toBe(200);
  const access = res.cookies.find((c) => c.name === "access_token")!.value;
  return { id: userId, cookie: `access_token=${access}`, subject: id };
}

const list = (cookie?: string) =>
  app.inject({ method: "GET", url: "/me/identities", headers: cookie ? { cookie } : {} });
const remove = (provider: string, cookie?: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/identities/${provider}`,
    headers: cookie ? { cookie } : {},
  });

describe("GET /me/identities", () => {
  it("S1 (AC13): a person sees their own identities, oldest first, with the provider's name and never a subject", async () => {
    const me = await arrival();
    const mine = subject();
    await identityApi.link(me.id, { provider: PARTNER.key, subject: mine });
    const other = await arrival();

    const res = await list(me.cookie);

    expect(res.statusCode, res.body).toBe(200);
    const { identities } = res.json() as { identities: Record<string, unknown>[] };
    expect(identities.map((identity) => identity.provider)).toEqual([MESSENGER.key, PARTNER.key]);
    expect(identities[0]).toEqual({
      provider: MESSENGER.key,
      label: MESSENGER.label,
      linkedAt: expect.stringMatching(/^\d{4}-/),
      lastSeenAt: expect.stringMatching(/^\d{4}-/),
    });
    // 🔒 Nobody's subject is in the answer: not theirs, not the other person's.
    for (const secret of [me.subject, mine, other.subject, other.id]) {
      expect(res.body).not.toContain(secret);
    }
    // And the other person reads their own one, not these two.
    const theirs = (await list(other.cookie)).json() as { identities: unknown[] };
    expect(theirs.identities).toHaveLength(1);
  });

  it("S2: an account with none is answered an empty list", async () => {
    const user = await asUser(app);
    const res = await list(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ identities: [] });
  });

  it("S3: nobody signed in is 401", async () => {
    expectError(await list(), 401);
  });
});

describe("DELETE /me/identities/{provider}", () => {
  it("S1: removes the person's identity of that provider, answers what is left, and the row is gone", async () => {
    const me = await arrival();
    await identityApi.link(me.id, { provider: PARTNER.key, subject: subject() });

    const res = await remove(PARTNER.key, me.cookie);

    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { identities: { provider: string }[] }).identities).toEqual([
      expect.objectContaining({ provider: MESSENGER.key }),
    ]);
    const rows = await prisma.externalIdentity.findMany({ where: { userId: me.id } });
    expect(rows.map((row) => row.provider)).toEqual([MESSENGER.key]);
    expect(
      await prisma.auditLog.count({
        where: { targetId: me.id, actorId: me.id, action: AuditAction.IdentityUnlinked },
      }),
    ).toBe(1);
  });

  it("S2 (AC13): another person's identity cannot be reached: a provider only THEY have is 404 identity.not_linked, and theirs stands", async () => {
    const me = await arrival();
    const other = await arrival();
    await identityApi.link(other.id, { provider: PARTNER.key, subject: subject() });

    const res = await remove(PARTNER.key, me.cookie);

    expect(expectError(res, 404).key).toBe("identity.not_linked");
    expect(await prisma.externalIdentity.count({ where: { userId: other.id } })).toBe(2);
    // The same answer for a provider nobody has and one nobody declares.
    expect(expectError(await remove("nobody_has_this", me.cookie), 404).key).toBe(
      "identity.not_linked",
    );
  });

  it("S3 (AC9): the only thing the account is reached by is not removed: 409 identity.last_identifier, and with an email address it is", async () => {
    const me = await arrival();

    const refused = await remove(MESSENGER.key, me.cookie);

    expect(expectError(refused, 409).key).toBe("identity.last_identifier");
    expect(await prisma.externalIdentity.count({ where: { userId: me.id } })).toBe(1);

    await prisma.user.update({ where: { id: me.id }, data: { email: "found@example.com" } });
    expect((await remove(MESSENGER.key, me.cookie)).statusCode).toBe(200);
    expect(await prisma.externalIdentity.count({ where: { userId: me.id } })).toBe(0);
  });

  it("S4: a provider that is not a key is 400; nobody signed in is 401 and nothing is removed", async () => {
    const me = await arrival();
    expectError(await remove("Not-A-Key", me.cookie), 400, "REQUEST_VALIDATION");
    expectError(await remove(MESSENGER.key), 401);
    expect(await prisma.externalIdentity.count({ where: { userId: me.id } })).toBe(1);
  });
});

describe("DELETE /admin/users/{id}/identities/{provider} (D13 of #1470)", () => {
  const take = (id: string, provider: string, cookie?: string) =>
    app.inject({
      method: "DELETE",
      url: `/admin/users/${id}/identities/${provider}`,
      headers: cookie ? { cookie } : {},
    });
  const rowsOf = (userId: string) => prisma.externalIdentity.count({ where: { userId } });

  it("A1: an operator takes one away, reads what is left, and the audit names them and not the person", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await arrival();
    await identityApi.link(person.id, { provider: PARTNER.key, subject: subject() });

    const res = await take(person.id, PARTNER.key, admin.cookie);

    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { identities: { provider: string }[] }).identities).toEqual([
      expect.objectContaining({ provider: MESSENGER.key }),
    ]);
    expect(res.body).not.toContain(person.subject);
    expect(await rowsOf(person.id)).toBe(1);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: person.id, action: AuditAction.IdentityUnlinked },
    });
    expect(audit.actorId).toBe(admin.id);
  });

  it("A2: the only thing the account is reached by is not taken: 409, and the row stands", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await arrival();
    expect(expectError(await take(person.id, MESSENGER.key, admin.cookie), 409).key).toBe(
      "identity.last_identifier",
    );
    expect(await rowsOf(person.id)).toBe(1);
  });

  it("A3: a provider the account has none of, and an account nobody has, are 404 and nobody else's row is touched", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await arrival();
    const other = await arrival();
    await identityApi.link(other.id, { provider: PARTNER.key, subject: subject() });
    for (const id of [person.id, "nobody-has-this-id"]) {
      expect(expectError(await take(id, PARTNER.key, admin.cookie), 404).key).toBe(
        "identity.not_linked",
      );
    }
    expect(await rowsOf(other.id)).toBe(2);
  });

  it("A4: an account that outranks the operator keeps its identity, and the same request from above is answered", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    await identityApi.link(senior.id, { provider: PARTNER.key, subject: subject() });
    await identityApi.link(junior.id, { provider: PARTNER.key, subject: subject() });

    expect(expectError(await take(senior.id, PARTNER.key, junior.cookie), 403).key).toBe(
      "role.cannot_act_on_role_at_or_above_your_level",
    );
    expect(await rowsOf(senior.id)).toBe(1);

    expect((await take(junior.id, PARTNER.key, senior.cookie)).statusCode).toBe(200);
    expect(await rowsOf(junior.id)).toBe(0);
  });

  it("A5: an admin without users.edit is 403, nobody signed in is 401, a malformed key is 400, and the row stands", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await arrival();
    expectError(await take(person.id, MESSENGER.key, weak.cookie), 403);
    expectError(await take(person.id, MESSENGER.key), 401);
    expectError(await take(person.id, "Not-A-Key", admin.cookie), 400, "REQUEST_VALIDATION");
    expect(await rowsOf(person.id)).toBe(1);
  });
});

describe("an account that started from an identity", () => {
  it('AC6: on an instance that requires a phone its profile reports missingIdentifiers: ["phone"], and none once it has one', async () => {
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
    const me = await arrival();

    const profile = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: me.cookie },
    });

    expect(profile.statusCode, profile.body).toBe(200);
    expect(profile.json().profile).toMatchObject({
      email: null,
      phone: null,
      missingIdentifiers: ["phone"],
    });

    await identityApi.attachVerifiedPhone(me.id, "+989125550177", { provider: MESSENGER.key });
    const after = await app.inject({
      method: "GET",
      url: "/me/profile",
      headers: { cookie: me.cookie },
    });
    expect(after.json().profile).toMatchObject({
      phone: "+989125550177",
      missingIdentifiers: [],
    });
  });

  it("keeps its identity as what is left of it: a number the instance does not require may be given up, and one it requires may not", async () => {
    // Email is what this instance requires (the default); the account has a
    // phone and an identity. Giving the phone up leaves the identity.
    const me = await arrival();
    await identityApi.attachVerifiedPhone(me.id, "+989125550178", { provider: MESSENGER.key });

    const cleared = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, me.cookie),
      payload: { phone: null },
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).phone).toBeNull();

    // Where the phone IS required it is changed, never removed.
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
    await identityApi.attachVerifiedPhone(me.id, "+989125550178", { provider: MESSENGER.key });
    const refused = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, me.cookie),
      payload: { phone: null },
    });
    expect(expectError(refused, 422).key).toBe("account.phone_required");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).phone).toBe(
      "+989125550178",
    );
  });

  it("an account with no identity is held to the rule as before: its last identifier is not removed", async () => {
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
    const user = await asUser(app, { email: null, phone: "+989125550179" } as never);
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "email");
    const refused = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, user.cookie),
      payload: { phone: null },
    });
    expectError(refused, 422);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).phone).toBe(
      "+989125550179",
    );
  });
});

describe("what an operator reads", () => {
  it("the user detail lists the person's identities with their subject, and the list and the search find the person by a subject, whole", async () => {
    const admin = await asAdmin(app);
    const headers = { cookie: admin.cookie };
    const person = await arrival();
    const bystander = await arrival();

    const detail = await app.inject({ method: "GET", url: `/admin/users/${person.id}`, headers });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().user.identities).toEqual([
      {
        provider: MESSENGER.key,
        label: MESSENGER.label,
        subject: person.subject,
        linkedAt: expect.stringMatching(/^\d{4}-/),
        verifiedAt: expect.stringMatching(/^\d{4}-/),
        lastSeenAt: expect.stringMatching(/^\d{4}-/),
      },
    ]);

    const found = await app.inject({
      method: "GET",
      url: `/admin/users?q=${encodeURIComponent(person.subject)}`,
      headers,
    });
    expect(found.statusCode, found.body).toBe(200);
    expect((found.json() as { users: { id: string }[] }).users.map((user) => user.id)).toEqual([
      person.id,
    ]);
    // Whole, never a fragment: the prefix every subject here shares finds nobody.
    const fragment = await app.inject({
      method: "GET",
      url: `/admin/users?q=${encodeURIComponent(`chat-${process.pid}`)}`,
      headers,
    });
    expect((fragment.json() as { users: unknown[] }).users).toEqual([]);

    const search = await app.inject({
      method: "GET",
      url: `/admin/search?q=${encodeURIComponent(person.subject)}`,
      headers,
    });
    expect(search.statusCode, search.body).toBe(200);
    expect(search.body).toContain(person.id);
    expect(search.body).not.toContain(bystander.id);
  });
});

describe("DELETE /me/identities/{provider} — F-271: only the doors that are switched on are a way in", () => {
  it("🔴 F-271: a phone the phone door is shut to does not make the last identity removable", async () => {
    // The default instance signs in by an emailed code only: no phone door.
    const me = await arrival();
    await prisma.user.update({ where: { id: me.id }, data: { phone: "+393401234567" } });

    const refused = await remove(MESSENGER.key, me.cookie);

    expect(expectError(refused, 409).key).toBe("identity.last_identifier");
    expect(await prisma.externalIdentity.count({ where: { userId: me.id } })).toBe(1);
  });

  it("F-271: the same phone is a way in where phone codes are on, and the identity goes", async () => {
    await setAuth("auth_otp_identifiers", "email,phone");
    const me = await arrival();
    await prisma.user.update({ where: { id: me.id }, data: { phone: "+393401234567" } });

    expect((await remove(MESSENGER.key, me.cookie)).statusCode).toBe(200);
  });

  it("F-271: an email address is a way in on the default instance", async () => {
    const me = await arrival();
    await prisma.user.update({ where: { id: me.id }, data: { email: "found@example.com" } });
    expect((await remove(MESSENGER.key, me.cookie)).statusCode).toBe(200);
  });
});
