import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { findUserByIdentifier } = await import("../../../src/services/auth/identifiers.js");

/**
 * A phone changed by support (#252, F-068).
 *
 * `PATCH /admin/users/{id}` wrote the number an operator typed onto the account at once, and
 * the number is a way in wherever sign-in by phone is on. Now a new number waits, pending,
 * for the code sent to it, which only the person can enter; the email and the old number are
 * told at once. A person who lost their phone and cannot sign in to enter a code is
 * `POST /admin/users/{id}/phone-override`: its own permission, a fresh step-up and a reason.
 * Both show in the person's activity feed.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  // The code travels by SMS, which is off until an operator turns it on.
  await setFeature("sms_notifications", true);
  vi.clearAllMocks();
});

const OLD = "+393401110001";
const NEW = "+393402220002";

/** An SMS gateway, without which no code can reach a number and the change is refused. */
const smsGateway = () =>
  prisma.notificationChannel.create({
    data: {
      name: `sms-${Math.random().toString(36).slice(2, 8)}`,
      type: "SMS_TWILIO",
      isActive: true,
      destinationMatch: [],
      config: {},
    },
  });

async function operator(capabilities: Parameters<typeof asAdminWithCapability>[1]) {
  const actor = await asAdminWithCapability(app, capabilities);
  const stepUp = await mintStepUpToken(app, actor.id);
  return { ...actor, fresh: `${actor.cookie}; step_up=${stepUp.token}`, stale: actor.cookie };
}

const proved = new Date("2026-01-01T00:00:00.000Z");
const person = () => asUser(app, { phone: OLD, phoneVerifiedAt: proved, firstName: "Roya" });

const patch = (cookie: string, id: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: `/admin/users/${id}`, headers: { cookie }, payload });

const override = (cookie: string | undefined, id: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: `/admin/users/${id}/phone-override`,
    headers: cookie ? { cookie } : {},
    payload,
  });

const sends = (eventKey: string) =>
  notifyMock.notify.mock.calls.filter((call) => call[0] === eventKey);

const rowOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

const feedOf = async (cookie: string) => {
  const res = await app.inject({
    method: "GET",
    url: "/me/security/activity",
    headers: { cookie, "accept-language": "fa" },
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  return res.json<{ items: { type: string; label: string }[] }>().items;
};

/** The same feed, read by the operator (`GET /admin/users/{id}/activity`), in Persian. */
const adminFeedOf = async (cookie: string, id: string) => {
  const res = await app.inject({
    method: "GET",
    url: `/admin/users/${id}/activity`,
    headers: { cookie, "accept-language": "fa" },
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  return res.json<{ items: { type: string; label: string }[] }>().items;
};

describe("PATCH /admin/users/{id} with a new phone — pending until its code (#252)", () => {
  it("S1 200 🔒 — the number is held pending, nothing is in force, and the code goes to the new number", async () => {
    await smsGateway();
    const admin = await operator(["users:manage"]);
    const roya = await person();

    const res = await patch(admin.cookie, roya.id, { phone: NEW, firstName: "Roya B." });

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().user).toMatchObject({
      phone: OLD,
      pendingPhone: { phone: NEW, expiresAt: expect.any(String) },
    });
    const row = await rowOf(roya.id);
    expect(row).toMatchObject({ phone: OLD, phoneVerifiedAt: proved, pendingPhone: NEW });
    expect(row.firstName).toBe("Roya B.");
    // 🔴 A pending number is no way in: the old one still finds the account, the new none.
    expect((await findUserByIdentifier(NEW, ["phone"]))?.user.id).toBeUndefined();
    expect((await findUserByIdentifier(OLD, ["phone"]))?.user.id).toBe(roya.id);
    // The code went to the NEW number, and nowhere else.
    const code = sends("account.phone_change_confirm");
    expect(code).toHaveLength(1);
    expect(code[0]![2]).toMatchObject({ user: NEW });
    // The person's own "you asked" notice is not sent: support's words are.
    expect(sends("account.phone_change_requested")).toHaveLength(0);
  });

  it("S2 🔒 — the email and the old number are told at once, and the log says from what to what", async () => {
    await smsGateway();
    const admin = await operator(["users:manage"]);
    const roya = await person();

    await patch(admin.cookie, roya.id, { phone: NEW });

    const told = sends("account.phone_change_started_by_support");
    expect(told.map((call) => (call[2] as { user: string }).user).sort()).toEqual(
      [roya.user.email, OLD].sort(),
    );
    expect(told[0]![1]).toMatchObject({ newPhone: NEW, expiresAt: expect.any(String) });
    const audit = await prisma.auditLog.findFirst({
      where: { targetId: roya.id, action: "user.phone_change" },
    });
    expect(audit).toMatchObject({
      actorId: admin.id,
      metadata: { from: OLD, to: NEW, pending: true },
    });
  });

  it("S3 200 — the person enters the code, and only then the number and its proof are written together", async () => {
    await smsGateway();
    const admin = await operator(["users:manage"]);
    const roya = await person();
    await patch(admin.cookie, roya.id, { phone: NEW });
    const code = String((sends("account.phone_change_confirm")[0]![1] as { code: string }).code);

    const confirmed = await app.inject({
      method: "POST",
      url: "/me/profile/phone/confirm",
      headers: { cookie: roya.cookie },
      payload: { code },
    });

    expect(confirmed.statusCode, confirmed.body.slice(0, 200)).toBe(200);
    const row = await rowOf(roya.id);
    expect(row.phone).toBe(NEW);
    expect(row.phoneVerifiedAt).not.toBeNull();
    expect(row.phoneVerifiedAt!.getTime()).toBeGreaterThan(proved.getTime());
    expect(row.pendingPhone).toBeNull();
  });

  it("S4 — the change shows in the person's activity feed, in their language", async () => {
    await smsGateway();
    const admin = await operator(["users:manage"]);
    const roya = await person();
    await patch(admin.cookie, roya.id, { phone: NEW });

    const feed = await feedOf(roya.cookie);
    expect(feed).toContainEqual(
      expect.objectContaining({
        type: "user.phone_change",
        label: "پشتیبانی شمارهٔ تلفن را تغییر داد یا درخواست تغییرش را داد",
      }),
    );
  });

  it("S5 422 — with no gateway to reach the number, the whole edit is refused and nothing is written", async () => {
    const admin = await operator(["users:manage"]);
    const roya = await person();

    const res = await patch(admin.cookie, roya.id, { phone: NEW, firstName: "Changed" });

    expect(expectError(res, 422).key).toBe("account.phone_verification_unavailable");
    expect(await rowOf(roya.id)).toMatchObject({
      phone: OLD,
      pendingPhone: null,
      firstName: "Roya",
    });
    expect(sends("account.phone_change_started_by_support")).toHaveLength(0);
  });

  it("S6 409 — a number another account holds is refused, and nothing is written", async () => {
    await smsGateway();
    const admin = await operator(["users:manage"]);
    const roya = await person();
    await asUser(app, { phone: NEW });

    const res = await patch(admin.cookie, roya.id, { phone: NEW });

    expect(expectError(res, 409).key).toBe("account.phone_in_use");
    expect((await rowOf(roya.id)).pendingPhone).toBeNull();
  });

  it("S7 — the stored number sent back with the form moves nothing and tells nobody", async () => {
    await smsGateway();
    const admin = await operator(["users:manage"]);
    const roya = await person();

    const res = await patch(admin.cookie, roya.id, { phone: OLD, firstName: "Roya" });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(await rowOf(roya.id)).toMatchObject({ phone: OLD, pendingPhone: null });
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });
});

describe("POST /admin/users/{id}/phone-override — a lost phone (#252)", () => {
  const body = { phone: NEW, reason: "Lost the phone; identity checked on a video call." };

  it("S1 200 🔒 — the number is in force at once, unproved, any pending change dropped, and the reason kept", async () => {
    await smsGateway();
    const admin = await operator(["users:manage", "phone_override:manage"]);
    const roya = await person();
    await patch(admin.cookie, roya.id, { phone: "+393403330003" });

    const res = await override(admin.fresh, roya.id, body);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().user).toMatchObject({
      phone: NEW,
      phoneVerifiedAt: null,
      pendingPhone: null,
    });
    expect(await rowOf(roya.id)).toMatchObject({
      phone: NEW,
      phoneVerifiedAt: null,
      pendingPhone: null,
      pendingPhoneCodeHash: null,
    });
    expect((await findUserByIdentifier(NEW, ["phone"]))?.user.id).toBe(roya.id);
    const audit = await prisma.auditLog.findFirst({
      where: { targetId: roya.id, action: "user.phone_override" },
    });
    expect(audit).toMatchObject({
      actorId: admin.id,
      metadata: { from: OLD, to: NEW, reason: body.reason },
    });
    // Told at the email AND at the number the account lost.
    const told = sends("account.phone_put_in_force_by_support");
    expect(told.map((call) => (call[2] as { user: string }).user).sort()).toEqual(
      [roya.user.email, OLD].sort(),
    );
    expect(told[0]![1]).toMatchObject({ newPhone: NEW });
    // The person's own sessions are ended, so the feed is read as the operator sees it.
    expect(await adminFeedOf(admin.cookie, roya.id)).toContainEqual(
      expect.objectContaining({
        type: "user.phone_override",
        label: "پشتیبانی شمارهٔ تلفن را ثبت کرد",
      }),
    );
  });

  it("S1b 🔒 — every session and trusted device on the account ends: the lost phone may be signed in", async () => {
    const admin = await operator(["users:manage", "phone_override:manage"]);
    const roya = await person();
    const later = new Date(Date.now() + 8.64e7);
    await prisma.refreshToken.createMany({
      data: [
        { userId: roya.id, tokenHash: `rt-a-${roya.id}`, expiresAt: later },
        { userId: roya.id, tokenHash: `rt-b-${roya.id}`, expiresAt: later },
      ],
    });
    await prisma.trustedDevice.create({
      data: { userId: roya.id, tokenHash: `td-${roya.id}`, expiresAt: later },
    });

    expect((await override(admin.fresh, roya.id, body)).statusCode).toBe(200);

    expect(await prisma.refreshToken.count({ where: { userId: roya.id, revokedAt: null } })).toBe(
      0,
    );
    expect(await prisma.trustedDevice.count({ where: { userId: roya.id, revokedAt: null } })).toBe(
      0,
    );
    const audit = await prisma.auditLog.findFirst({
      where: { targetId: roya.id, action: "user.phone_override" },
    });
    expect((audit?.metadata as { sessionsEnded: number }).sessionsEnded).toBeGreaterThanOrEqual(2);
    expect(audit?.metadata).toMatchObject({ devicesForgotten: 1 });
  });

  it("S1c — an account with no email is told once, at the number it lost", async () => {
    const admin = await operator(["phone_override:manage"]);
    const phoneOnly = await asUser(app, { email: null, phone: OLD, firstName: "Sara" });

    expect((await override(admin.fresh, phoneOnly.id, body)).statusCode).toBe(200);

    const told = sends("account.phone_put_in_force_by_support");
    expect(told.map((call) => (call[2] as { user: string }).user)).toEqual([OLD]);
  });

  it("S2 403 — `users:manage` alone does not reach it, and nothing changes", async () => {
    const admin = await operator(["users:manage"]);
    const roya = await person();

    const res = await override(admin.fresh, roya.id, body);

    expectError(res, 403);
    expect((await rowOf(roya.id)).phone).toBe(OLD);
  });

  it("S3 — it needs a FRESH step-up", async () => {
    const admin = await operator(["phone_override:manage"]);
    const roya = await person();

    const res = await override(admin.stale, roya.id, body);

    expect([401, 403]).toContain(res.statusCode);
    expect((await rowOf(roya.id)).phone).toBe(OLD);
  });

  it("S4 400 — a reason is required", async () => {
    const admin = await operator(["phone_override:manage"]);
    const roya = await person();

    expectError(await override(admin.fresh, roya.id, { phone: NEW }), 400);
    expect((await rowOf(roya.id)).phone).toBe(OLD);
  });

  it("S5 403 — never one's own account, and never by an operator acting for one organisation", async () => {
    const admin = await operator(["phone_override:manage"]);
    const own = await override(admin.fresh, admin.id, body);
    expect(expectError(own, 403).key).toBe("account.phone_override_not_your_own");

    const roya = await person();
    const org = await prisma.organization.create({ data: { key: "org-p", name: "P" } });
    const outsider = await asOperatorIn(app, org, ["phone_override:manage"]);
    const stepUp = await mintStepUpToken(app, outsider.id);
    const res = await app.inject({
      method: "POST",
      url: `/admin/users/${roya.id}/phone-override`,
      headers: { ...outsider.headers, cookie: `${outsider.cookie}; step_up=${stepUp.token}` },
      payload: body,
    });
    expect(expectError(res, 403).key).toBe("account.phone_override_is_the_instances");
    expect((await rowOf(roya.id)).phone).toBe(OLD);
  });

  it("S6 409 and 422 — a number somebody holds, and the number the account already has", async () => {
    const admin = await operator(["phone_override:manage"]);
    const roya = await person();
    await asUser(app, { phone: NEW });

    expect(expectError(await override(admin.fresh, roya.id, body), 409).key).toBe(
      "account.phone_in_use",
    );
    const same = await override(admin.fresh, roya.id, { ...body, phone: OLD });
    expect(expectError(same, 422).key).toBe("account.phone_unchanged");
  });
});
