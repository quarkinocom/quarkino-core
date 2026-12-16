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
const { expectError } = await import("../../helpers/contract.js");
const { identityApi } = await import("../../../src/modules/kernel/public/identities.js");
const { fixtureMessengerModule, MESSENGER } =
  await import("../../fixtures/modules/fixture-messenger/module.js");
const { AUTH_SETTINGS_GROUP, AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY } =
  await import("../../../src/services/settings/auth-settings.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");

const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const { expectCookieSession } = await import("../../helpers/token-transport.js");

/**
 * `POST /auth/handoff` (M81 T81.11): a code a module was issued for a person
 * it verified, exchanged for that person's session. The module is a fixture
 * that stands in for a messenger's bot; the code is issued the way the bot
 * would issue it (`identityApi.createSessionHandoff`) and exchanged the way a
 * browser opening the link would.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [fixtureMessengerModule] });
  await app.ready();
}, 60_000);
afterAll(async () => app.close());

let sequence = 0;
/** Each call from its own address: the door is rate-limited per IP, correctly. */
const from = () => `10.81.${Math.floor(++sequence / 250)}.${sequence % 250}`;
const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
  res.cookies.find((c) => c.name === name)?.value;

const exchange = (code: unknown, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/auth/handoff",
    payload: { code },
    headers,
    remoteAddress: from(),
  });

/** A person who came in through the messenger: no email, no phone. */
async function person(): Promise<string> {
  const { userId } = await identityApi.signIn({
    provider: MESSENGER.key,
    subject: `chat-${process.pid}-${++sequence}`,
  });
  return userId;
}

/** A role assignment and nothing else: the account's `role` column stays CUSTOMER. */
async function grantARole(userId: string): Promise<void> {
  const role = await prisma.role.create({
    data: { key: `handoff-${process.pid}-${++sequence}`, name: "Support", level: 10 },
  });
  await prisma.roleAssignment.create({ data: { userId, roleId: role.id } });
}

const sessionsOf = (userId: string) => prisma.refreshToken.count({ where: { userId } });
const audits = (userId: string, action: string) =>
  prisma.auditLog.count({ where: { targetId: userId, action } });

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.setting.create({
    data: {
      key: AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY,
      group: AUTH_SETTINGS_GROUP,
      label: "providers",
      type: "TEXT",
      value: MESSENGER.key,
    },
  });
});

describe("POST /auth/handoff", () => {
  it("S1 (AC10): the first exchange issues a session of that person, by cookie, and the session reads their profile", async () => {
    const userId = await person();
    const { code } = await identityApi.createSessionHandoff(userId);

    const res = await exchange(code);

    // A browser is handed cookies and is answered no token field at all.
    expectCookieSession(res);
    expect(res.json()).toMatchObject({ isNewUser: false, user: { id: userId } });
    const access = cookie(res, "access_token");
    expect(access).toBeTruthy();
    expect(cookie(res, "refresh_token")).toBeTruthy();
    // 🔒 No step-up window: a module vouched, the person authenticated nothing.
    expect(cookie(res, "step_up")).toBeUndefined();
    expect(res.json().stepUpToken).toBeUndefined();
    expect(await sessionsOf(userId)).toBe(1);

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${access}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.id).toBe(userId);

    const row = await prisma.sessionHandoff.findFirstOrThrow({ where: { userId } });
    expect(row.usedAt).toBeInstanceOf(Date);
    expect(await audits(userId, AuditAction.IdentityHandoffIssued)).toBe(1);
    expect(await audits(userId, AuditAction.IdentityHandoffUsed)).toBe(1);
  });

  it("S2 (AC10): under token transport the session is in the body and no cookie is set", async () => {
    const userId = await person();
    const { code } = await identityApi.createSessionHandoff(userId);

    const res = await exchange(code, { "x-session-transport": "token" });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.cookies).toHaveLength(0);
    const body = res.json();
    expect(body.accessToken).toEqual(expect.any(String));
    expect(body.refreshToken).toEqual(expect.any(String));
    expect(res.headers["cache-control"]).toContain("no-store");
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(me.json().user.id).toBe(userId);
    const session = await prisma.refreshToken.findFirstOrThrow({ where: { userId } });
    expect(session.transport).toBe("token");
  });

  it("S3 (AC10): the second exchange of a code is 401 auth.handoff_invalid and issues nothing", async () => {
    const userId = await person();
    const { code } = await identityApi.createSessionHandoff(userId);
    expect((await exchange(code)).statusCode).toBe(200);

    const again = await exchange(code);

    expect(expectError(again, 401).key).toBe("auth.handoff_invalid");
    expect(again.cookies).toHaveLength(0);
    expect(await sessionsOf(userId)).toBe(1);
    expect(await audits(userId, AuditAction.IdentityHandoffUsed)).toBe(1);
  });

  it("S3 (AC10): spending a code is one conditional write: the statement that spent it spends nothing the second time", async () => {
    // Two exchanges under Promise.all serialise on the pool and prove nothing
    // (lane contract). What makes a code single-use is the `where` of one
    // UPDATE, so that statement is run twice against one row.
    const { spendSessionHandoff } =
      await import("../../../src/repositories/identity/session-handoff.repository.js");
    const userId = await person();
    const { code } = await identityApi.createSessionHandoff(userId);
    const hash = hashOpaqueToken(code);

    expect(await spendSessionHandoff(hash, new Date())).toMatchObject({ userId });
    expect(await spendSessionHandoff(hash, new Date())).toBeNull();
  });

  it("S4 (AC10): an expired code is 401, and so is one nobody issued, with the same answer", async () => {
    const userId = await person();
    const { code } = await identityApi.createSessionHandoff(userId);
    await prisma.sessionHandoff.updateMany({
      where: { userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const expired = await exchange(code);
    const unknown = await exchange("z".repeat(64));

    expect(expectError(expired, 401).key).toBe("auth.handoff_invalid");
    expect(expectError(unknown, 401).key).toBe("auth.handoff_invalid");
    expect(expired.json()).toEqual(unknown.json());
    expect(await sessionsOf(userId)).toBe(0);
    // An expired code was not spent by the attempt: nothing was written.
    expect((await prisma.sessionHandoff.findFirstOrThrow({ where: { userId } })).usedAt).toBeNull();
  });

  it("S5 (AC10): the code is stored hashed: no column of any row holds it, and the default life is 120 seconds", async () => {
    const userId = await person();
    const before = Date.now();
    const { code } = await identityApi.createSessionHandoff(userId);

    expect(code.length).toBeGreaterThanOrEqual(43);
    const rows = await prisma.$queryRaw<{ row: string }[]>`
      SELECT row_to_json(h)::text AS row FROM session_handoffs h`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.row).not.toContain(code);
    expect(rows[0]!.row).toContain(hashOpaqueToken(code));
    const audit = await prisma.$queryRaw<{ row: string }[]>`
      SELECT row_to_json(a)::text AS row FROM audit_logs a`;
    expect(audit.map((entry) => entry.row).join("\n")).not.toContain(code);

    const stored = await prisma.sessionHandoff.findFirstOrThrow({ where: { userId } });
    const life = stored.expiresAt.getTime() - before;
    expect(life).toBeGreaterThan(115_000);
    expect(life).toBeLessThan(125_000);

    // A module may ask for less or more, up to ten minutes and never beyond.
    await identityApi.createSessionHandoff(userId, { ttlSeconds: 86_400 });
    const longest = await prisma.sessionHandoff.findFirstOrThrow({
      where: { userId },
      orderBy: { expiresAt: "desc" },
    });
    expect(longest.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(600_000);
  });

  it("S6 (AC11): an account with two-factor on is answered the two-factor challenge and no session", async () => {
    const userId = await person();
    await prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabledAt: new Date(), twoFactorSecret: "encrypted-secret" },
    });
    const { code } = await identityApi.createSessionHandoff(userId);

    const res = await exchange(code);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ twoFactorRequired: true, challengeToken: expect.any(String) });
    expect(res.cookies).toHaveLength(0);
    expect(await sessionsOf(userId)).toBe(0);
    // The code is spent all the same: the challenge is what goes on from here.
    expect(expectError(await exchange(code), 401).key).toBe("auth.handoff_invalid");
  });

  it("S7: an account deactivated after the code was issued is answered as a wrong code is, and the code is spent", async () => {
    const userId = await person();
    const { code } = await identityApi.createSessionHandoff(userId);
    await prisma.user.update({ where: { id: userId }, data: { status: "DISABLED" } });

    const refused = await exchange(code);
    const unknown = await exchange("y".repeat(64));

    expect(expectError(refused, 401).key).toBe("auth.handoff_invalid");
    expect(refused.json()).toEqual(unknown.json());
    expect(await sessionsOf(userId)).toBe(0);
    expect(
      (await prisma.sessionHandoff.findFirstOrThrow({ where: { userId } })).usedAt,
    ).toBeInstanceOf(Date);
  });

  it("🔴 S10 (review A5): an account that holds a role is issued no code, by the panel's door or by a grant alone; the same call for a customer is a code", async () => {
    const byDoor = await person();
    await prisma.user.update({ where: { id: byDoor }, data: { role: "ADMIN" } });
    // Demoted, the grant kept (#817): a customer by its column.
    const byGrant = await person();
    await grantARole(byGrant);
    const customer = await person();

    for (const userId of [byDoor, byGrant]) {
      const refused = await identityApi.createSessionHandoff(userId).then(
        () => null,
        (error: { messageKey?: string; statusCode?: number }) => error,
      );
      expect([refused?.messageKey, refused?.statusCode]).toEqual([
        "identity.handoff_role_holder",
        403,
      ]);
      expect(await prisma.sessionHandoff.count({ where: { userId } })).toBe(0);
      expect(await audits(userId, AuditAction.IdentityHandoffIssued)).toBe(0);
    }

    const { code } = await identityApi.createSessionHandoff(customer);
    expect((await exchange(code)).statusCode).toBe(200);
    expect(await sessionsOf(customer)).toBe(1);
  });

  it("🔴 S11 (review A5): a role granted between the issue and the exchange: the code is answered as a wrong code is, is spent, and opens no session; the same code for an account that was given none opens one", async () => {
    const promoted = await person();
    const granted = await person();
    const customer = await person();
    const codes = {
      promoted: (await identityApi.createSessionHandoff(promoted)).code,
      granted: (await identityApi.createSessionHandoff(granted)).code,
      customer: (await identityApi.createSessionHandoff(customer)).code,
    };
    await prisma.user.update({ where: { id: promoted }, data: { role: "ADMIN" } });
    await grantARole(granted);

    const unknown = await exchange("z".repeat(64));
    for (const [userId, code] of [
      [promoted, codes.promoted],
      [granted, codes.granted],
    ] as const) {
      const refused = await exchange(code);
      expect(expectError(refused, 401).key).toBe("auth.handoff_invalid");
      // One answer for every refusal at this door: nothing says "an operator".
      expect(refused.json()).toEqual(unknown.json());
      expect(refused.cookies).toEqual([]);
      expect(await sessionsOf(userId)).toBe(0);
      expect(
        (await prisma.sessionHandoff.findFirstOrThrow({ where: { userId } })).usedAt,
      ).toBeInstanceOf(Date);
      expect(await audits(userId, AuditAction.IdentityHandoffUsed)).toBe(0);
    }

    const opened = await exchange(codes.customer);
    expect(opened.statusCode).toBe(200);
    expect(opened.json()).toMatchObject({ user: { id: customer } });
    expect(await sessionsOf(customer)).toBe(1);
  });

  it("S8: a body that is not a code is 400, and a body with more than a code is 400", async () => {
    for (const payload of [{}, { code: "short" }, { code: 12 }, { code: "c".repeat(300) }]) {
      const res = await app.inject({
        method: "POST",
        url: "/auth/handoff",
        payload,
        remoteAddress: from(),
      });
      expectError(res, 400, "REQUEST_VALIDATION");
    }
    const extra = await app.inject({
      method: "POST",
      url: "/auth/handoff",
      payload: { code: "c".repeat(64), userId: "somebody" },
      remoteAddress: from(),
    });
    expectError(extra, 400, "REQUEST_VALIDATION");
    expect(await prisma.refreshToken.count()).toBe(0);
  });

  it("S9: the door is rate-limited as the other sign-in doors: the eleventh attempt from one address in the window is 429", async () => {
    const address = "10.99.81.11";
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/auth/handoff",
        payload: { code: "w".repeat(64) },
        remoteAddress: address,
      });
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
  });
});
