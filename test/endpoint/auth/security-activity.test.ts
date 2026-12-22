import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What happened to this account, told to the person it happened to
 * (M34 T34.3a).
 *
 * The sign-in half shipped in M20 and the review said so before a line was
 * written here. What this proves is the composition: the account CHANGES join
 * the sign-ins as one story, an audit action reaches a customer only by being
 * on the allow-list, and the feed carries no email address at all.
 *
 * That last one is AC6, and it is a property rather than a filter — a feed
 * scoped by USER ID with no address in its shape cannot surface an attempt
 * recorded against a mistyped one.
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
const { asUser, asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { recordAudit } = await import("../../../src/services/audit/audit.service.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

interface Item {
  id: string;
  at: string;
  type: string;
  label: string;
  ipAddress: string | null;
  performedBy: { id: string; displayName: string } | null;
}
interface Feed {
  items: Item[];
  total: number;
  user?: { id: string };
}

const feed = async (cookie: string, query = "") =>
  (
    await app.inject({
      method: "GET",
      url: `/me/security/activity${query}`,
      headers: { cookie },
    })
  ).json() as Feed;

/** A sign-in attempt, as `recordAttempt` writes them. */
async function attempt(
  userId: string | null,
  email: string,
  success: boolean,
  failureReason?: string,
) {
  await prisma.loginAttempt.create({
    data: {
      userId,
      email,
      success,
      failureReason: failureReason ?? null,
      method: "otp",
      context: "customer",
      ipAddress: "203.0.113.5",
      userAgent: "Firefox",
    },
  });
}

describe("the security activity feed (M34 T34.3a)", () => {
  it("tells the sign-in story and the account-change story as ONE list", async () => {
    const customer = await asUser(app);
    await attempt(customer.id, customer.email, true);
    await attempt(customer.id, customer.email, false, "bad_password");
    await recordAudit({
      actorId: customer.id,
      action: "account.2fa.enable",
      targetType: "user",
      targetId: customer.id,
    });

    const body = await feed(customer.cookie);

    expect(body.total).toBe(3);
    expect(body.items.map((i) => i.type).sort()).toEqual([
      "account.2fa.enable",
      "sign_in",
      "sign_in_failed",
    ]);
    // Newest first, across both sources.
    const times = body.items.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("labels each row, including the REASON a sign-in failed", async () => {
    const customer = await asUser(app);
    await attempt(customer.id, customer.email, false, "twofa_failed");

    const body = await feed(customer.cookie);
    expect(body.items[0]!.label).toBe("Failed sign-in — second factor not accepted");
  });

  it("answers in the caller's language", async () => {
    const customer = await asUser(app, { locale: "fa" });
    await attempt(customer.id, customer.email, true);

    const body = await feed(customer.cookie);
    expect(body.items[0]!.label).toBe("ورود");
  });

  it("names the OPERATOR when somebody else did it, and nobody when they did", async () => {
    const customer = await asUser(app);
    const operator = await asBareAdmin(app, { firstName: "Sina", lastName: "Rad" });

    await recordAudit({
      actorId: operator.id,
      action: "user.session_revoke",
      targetType: "user",
      targetId: customer.id,
    });
    await recordAudit({
      actorId: customer.id,
      action: "account.2fa.enable",
      targetType: "user",
      targetId: customer.id,
    });

    const body = await feed(customer.cookie);
    const byOperator = body.items.find((i) => i.type === "user.session_revoke")!;
    const byThemselves = body.items.find((i) => i.type === "account.2fa.enable")!;

    expect(byOperator.performedBy?.displayName).toBe("Sina Rad");
    expect(byThemselves.performedBy).toBeNull();
  });
});

describe("the filters the feed's querystring declares (#1127)", () => {
  // `listQuerySchema` spreads the baseline contract, so the document offers
  // `sort`, `createdFrom`/`createdTo`, `ids` and `notIds` on both routes. The
  // service read the page and nothing else: every query below answered both
  // rows, newest first. The feed is a MERGE of two tables, so each filter is
  // checked against a row from each — a bound pushed into one half and not the
  // other would still pass a test that used only sign-ins.
  const DAY = 24 * 60 * 60 * 1000;

  async function twoRows(customer: { id: string; email: string }) {
    await attempt(customer.id, customer.email, true);
    const signIn = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: customer.id } });
    await prisma.loginAttempt.update({
      where: { id: signIn.id },
      data: { createdAt: new Date(Date.now() - 3 * DAY) },
    });
    await recordAudit({
      actorId: customer.id,
      action: "account.2fa.enable",
      targetType: "user",
      targetId: customer.id,
    });
    const change = await prisma.auditLog.findFirstOrThrow({
      where: { action: "account.2fa.enable", actorId: customer.id },
    });
    await prisma.auditLog.update({
      where: { id: change.id },
      data: { createdAt: new Date(Date.now() - DAY) },
    });
    return { signIn: signIn.id, change: change.id, between: new Date(Date.now() - 2 * DAY) };
  }

  const types = (body: Feed) => {
    expect(body.total, "the total counts the filtered set").toBe(body.items.length);
    return body.items.map((item) => item.type);
  };

  it("applies the sort, both date bounds and the id set, across both sources", async () => {
    const customer = await asUser(app);
    const { signIn, change, between } = await twoRows(customer);
    const at = encodeURIComponent(between.toISOString());

    expect(types(await feed(customer.cookie))).toEqual(["account.2fa.enable", "sign_in"]);
    expect(types(await feed(customer.cookie, "?sort=createdAt"))).toEqual([
      "sign_in",
      "account.2fa.enable",
    ]);
    expect(types(await feed(customer.cookie, `?createdFrom=${at}`))).toEqual([
      "account.2fa.enable",
    ]);
    expect(types(await feed(customer.cookie, `?createdTo=${at}`))).toEqual(["sign_in"]);
    expect(types(await feed(customer.cookie, `?ids=${signIn}`))).toEqual(["sign_in"]);
    expect(types(await feed(customer.cookie, `?notIds=${signIn}`))).toEqual(["account.2fa.enable"]);
    expect(change).toBeTruthy();
  });

  it("applies them on the operator's view too — it is the same composition", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    const { between } = await twoRows(customer);
    const at = encodeURIComponent(between.toISOString());

    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/activity?createdFrom=${at}`,
      headers: { cookie: admin.cookie },
    });

    expect(res.statusCode).toBe(200);
    expect(types(res.json() as Feed)).toEqual(["account.2fa.enable"]);
  });
});

describe("what the feed will not say (M34 T34.3a)", () => {
  it("carries no email address at all — not even the caller's own", async () => {
    const customer = await asUser(app);
    await attempt(customer.id, customer.email, true);

    const res = await app.inject({
      method: "GET",
      url: "/me/security/activity",
      headers: { cookie: customer.cookie },
    });
    // AC6 as a property rather than a filter: there is no address in the shape,
    // so there is none to leak — theirs or anybody's.
    expect(res.body).not.toContain(customer.email);
  });

  it("never surfaces an attempt recorded against a MISTYPED address", async () => {
    const customer = await asUser(app);
    // Somebody meant to type the customer's address and got it wrong. The row
    // belongs to no account, and must belong to no feed.
    await attempt(null, `typo-${unique()}@example.com`, false, "unknown_account");
    await attempt(customer.id, customer.email, true);

    const body = await feed(customer.cookie);
    expect(body.total).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.type).toBe("sign_in");
  });

  it("shows only the caller's own events — proved with two actors", async () => {
    const mine = await asUser(app);
    const theirs = await asUser(app);
    await attempt(mine.id, mine.email, true);
    await attempt(theirs.id, theirs.email, true);
    await attempt(theirs.id, theirs.email, false, "bad_password");
    await recordAudit({
      actorId: theirs.id,
      action: "account.2fa.enable",
      targetType: "user",
      targetId: theirs.id,
    });

    const ours = await feed(mine.cookie);
    const others = await feed(theirs.cookie);
    // Both the count AND the rows. A probe that unscoped only the row query
    // left the count correct, and a test that checked one of them agreed with
    // it.
    expect(ours.total).toBe(1);
    expect(ours.items).toHaveLength(1);
    expect(others.total).toBe(3);
    expect(others.items).toHaveLength(3);
  });

  it("passes on an audit action that is not on the allow-list", async () => {
    const customer = await asUser(app);
    // A real action, written about this user, that is operator-internal. The
    // allow-list is the direction that makes a forgotten action invisible
    // rather than published.
    await recordAudit({
      actorId: customer.id,
      action: "user.sessions_read",
      targetType: "user",
      targetId: customer.id,
    });
    await recordAudit({
      actorId: customer.id,
      action: "coupon.update",
      targetType: "user",
      targetId: customer.id,
    });

    const body = await feed(customer.cookie);
    expect(body.total).toBe(0);
  });

  it("stops at the retention horizon, using the setting the prune worker uses", async () => {
    const customer = await asUser(app);
    await prisma.setting.create({
      data: {
        key: "security_log_retention_days",
        group: "security",
        label: "Retention",
        type: "NUMBER",
        value: 7,
      },
    });

    await attempt(customer.id, customer.email, true);
    const old = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: customer.id } });
    await prisma.loginAttempt.update({
      where: { id: old.id },
      data: { createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
    });
    const stale = await recordAudit({
      actorId: customer.id,
      action: "account.2fa.enable",
      targetType: "user",
      targetId: customer.id,
    });
    void stale;
    const auditRow = await prisma.auditLog.findFirstOrThrow({
      where: { action: "account.2fa.enable" },
    });
    await prisma.auditLog.update({
      where: { id: auditRow.id },
      data: { createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
    });

    // One policy, not two: the worker prunes the attempts, and the audit half
    // is bounded by the same number at read time rather than by a second job.
    expect((await feed(customer.cookie)).total).toBe(0);
  });
});

describe("the operator's view of the same feed (M34 T34.3a)", () => {
  it("is the same composition, with the subject named", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app, { firstName: "Nasrin", lastName: "Pour" });
    await attempt(customer.id, customer.email, true);

    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/activity`,
      headers: { cookie: admin.cookie },
    });
    const body = res.json() as Feed;

    expect(res.statusCode).toBe(200);
    expect(body.user?.id).toBe(customer.id);
    expect(body.items).toHaveLength(1);
    // Still no address, even for an operator — they have the user record for
    // that, and this surface has no business being a second way to read one.
    expect(res.body).not.toContain(customer.email);
  });

  it("audits the read", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);

    await app.inject({
      method: "GET",
      url: `/admin/users/${customer.id}/activity`,
      headers: { cookie: admin.cookie },
    });

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "user.activity_read" },
    });
    expect(entry.actorId).toBe(admin.id);
    expect(entry.targetId).toBe(customer.id);
  });

  it("is closed to an admin who may not view users, and 404s an unknown account", async () => {
    const customer = await asUser(app);
    const weak = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: `r_${unique()}`,
        name: "Editor-ish",
        level: 40,
        capabilities: { create: [{ capability: "content:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: weak.id, roleId: role.id } });
    await invalidateUser(weak.id);

    expect(
      (
        await app.inject({
          method: "GET",
          url: `/admin/users/${customer.id}/activity`,
          headers: { cookie: weak.cookie },
        })
      ).statusCode,
    ).toBe(403);

    const admin = await asAdmin(app, ["users:manage"]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/users/usr_nobody/activity",
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe("GET /me/security/activity — F-267: an operator's act on somebody is not in the operator's own feed", () => {
  it("🔴 F-267: closing a customer's account and ending their session read as the customer's, not the operator's", async () => {
    const operator = await asAdmin(app, ["users:manage"]);
    const customer = await asUser(app);
    await recordAudit({
      actorId: operator.id,
      action: "user.deactivate",
      targetType: "user",
      targetId: customer.id,
    });
    await recordAudit({
      actorId: operator.id,
      action: "user.session_revoke",
      targetType: "user",
      targetId: customer.id,
    });

    const mine = await feed(operator.cookie);
    expect(
      mine.items.map((i) => i.type),
      "the operator reads their own act as done to them",
    ).toEqual([]);

    const theirs = await feed(customer.cookie);
    expect(theirs.items.map((i) => i.type).sort()).toEqual([
      "user.deactivate",
      "user.session_revoke",
    ]);
    expect(theirs.items[0]!.performedBy?.id).toBe(operator.id);
  });
});
