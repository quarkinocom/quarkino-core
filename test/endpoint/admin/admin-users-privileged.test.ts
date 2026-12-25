import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The privileged mutations on a customer's account (M30 T30.57, #626).
 *
 * Six endpoints, and the issue's own line for them is the right one: privilege
 * escalation lives here or nowhere. Activation decides whether somebody can get
 * in at all; the role flip decides whether they arrive at the panel; the email
 * change decides **which address the account answers to**, which is the same
 * question as who owns it.
 *
 * Two of the four acceptance criteria describe the code. The other two turned
 * out to describe mechanisms that are not there, and measuring the difference is
 * most of what this file does:
 *
 * - AC 1 imagines this bundle is where an admin could escalate. It is not — the
 *   role flip grants **no capabilities at all** since #537, and the grant
 *   surface is `PUT /admin/users/{id}/roles` in a later bundle. What it found
 *   instead is that demotion revokes the password and keeps the grants (#817).
 * - AC 3 imagines a pending-email state that round-trips. There is none: the new
 *   address is written immediately, is usable for login unverified, and the
 *   previous owner is never told (#816).
 *
 * `notify` is a double AND the instrument here. Who is told, and who is not, is
 * the subject of three scenarios, so the mock is hoisted rather than anonymous.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asDeveloper, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");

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

/** A customer holding a cookie that a real sign-in would have issued. */
async function signedInCustomer() {
  const person = await asUser(app, { firstName: "Sofia", lastName: "Rossi" });
  const pair = await issueTokenPair(app, person.id, {
    ipAddress: "10.0.0.9",
    userAgent: "Firefox",
  });
  return { ...person, live: `access_token=${pair.accessToken}` };
}

/** A fresh cookie for somebody whose ROLE changed — the old one carries the old claims. */
const freshCookieFor = async (userId: string) =>
  `access_token=${(await issueTokenPair(app, userId, {})).accessToken}`;

const addressFor = (userId: string, over: Record<string, unknown> = {}) =>
  prisma.address.create({
    data: {
      userId,
      firstName: "Sofia",
      lastName: "Rossi",
      address1: "Via Roma 1",
      city: "Milano",
      zip: "20100",
      countryCode: "IT",
      ...over,
    } as never,
  });

/** Every notification the flow produced, as `[event, recipient]` pairs. */
const notifications = () =>
  mockNotify.notify.mock.calls.map((c) => [c[0], (c[2] as { user?: string })?.user] as const);

/** The role keys an account actually holds, read from the rows. */
const roleKeysOf = async (userId: string) =>
  (
    await prisma.roleAssignment.findMany({
      where: { userId },
      select: { role: { select: { key: true } } },
    })
  )
    .map((a) => a.role.key)
    .sort();

const auditRows = (action: string) =>
  prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });

describe("POST /admin/users/{id}/deactivate — closing the door", () => {
  it("🔴 S1 200 — the cookie already in their hand stops working, at once (AC 2)", async () => {
    // The criterion asks for effect on the NEXT REQUEST rather than at token
    // expiry, and the only way to tell those apart is to hold a token issued
    // before the act and use it after. A test that signed in again afterwards
    // would pass against an implementation that waits for the JWT to lapse.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(200);

    const res = await call("POST", `/admin/users/${person.id}/deactivate`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().user.status).toBe("DISABLED");
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(401);
    await expectPersisted("user", { id: person.id }, { status: "DISABLED" });
    // And the refresh side too, so they cannot mint a new access token from a
    // chain the deactivation left alive.
    expect(await prisma.refreshToken.count({ where: { userId: person.id, revokedAt: null } })).toBe(
      0,
    );
  });

  it("S2 409 — an operator cannot close their own door", async () => {
    // Not a courtesy: the guard is what stops an operator locking themselves
    // out mid-action, and the same rule protects the last active admin.
    const admin = await asAdmin(app, ["users:manage"]);

    expectError(await call("POST", `/admin/users/${admin.id}/deactivate`, admin.cookie), 409);
    await expectPersisted("user", { id: admin.id }, { status: "ACTIVE" });
  });

  it("S3 404 — an account that does not exist", async () => {
    const admin = await asAdmin(app, ["users:manage"]);

    expectError(await call("POST", "/admin/users/usr_nobody/deactivate", admin.cookie), 404);
  });

  it("S4 — it is audited, and it needs users:block rather than users:edit", async () => {
    // The route declares `users.block`, which is its own action rather than a
    // synonym for edit: blocking somebody is a different decision from
    // correcting their phone number. No role can hold one without the other
    // today (both expand from `users:manage`), so no actor here can show which
    // of the two a route asks for: `test/unit/admin-user-route-guards.test.ts`
    // reads the declaration instead.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    await call("POST", `/admin/users/${person.id}/deactivate`, admin.cookie);

    const rows = await auditRows("user.deactivate");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: person.id, actorId: admin.id });
  });

  it("S5 403/401 — an admin without users:manage, and no session, and they stay signed in", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();

    expectError(await call("POST", `/admin/users/${person.id}/deactivate`, weak.cookie), 403);
    expect((await call("POST", `/admin/users/${person.id}/deactivate`)).statusCode).toBe(401);
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(200);
  });
});

describe("POST /admin/users/{id}/activate — opening it again", () => {
  it("S1 200 — the account opens again; the session that was ended does not", async () => {
    // INVERTED by #864, and the old comment is why. It said "the deactivation
    // revoked the REFRESH chain permanently; the access token is only as dead as
    // the account is" — which was true only because nothing asked whether the
    // SESSION was still live. Now the access token carries its session id and
    // the guard reads the row, so "revoked permanently" means what it says and
    // reactivation restores the ACCOUNT rather than the sessions somebody ended
    // on purpose.
    //
    // That is the better answer: an account that was disabled and re-enabled is
    // exactly the situation in which signing in again is worth the friction.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    await call("POST", `/admin/users/${person.id}/deactivate`, admin.cookie);
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(401);

    const res = await call("POST", `/admin/users/${person.id}/activate`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().user.status).toBe("ACTIVE");
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(401);
    // And the account itself is usable again — without this, a guard that
    // refused the reactivated account entirely would satisfy the line above.
    expect((await call("GET", "/auth/me", await freshCookieFor(person.id))).statusCode).toBe(200);
  });

  it("S2 200 — activating an already-active account is idempotent, not a conflict", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("POST", `/admin/users/${person.id}/activate`, admin.cookie);

    expect(res.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { status: "ACTIVE" });
  });

  it("S3 404 — an account that does not exist", async () => {
    const admin = await asAdmin(app, ["users:manage"]);

    expectError(await call("POST", "/admin/users/usr_nobody/activate", admin.cookie), 404);
  });

  it("S4 — it is audited as its own act, distinct from the deactivation", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    await call("POST", `/admin/users/${person.id}/deactivate`, admin.cookie);
    await call("POST", `/admin/users/${person.id}/activate`, admin.cookie);

    expect((await auditRows("user.deactivate")).map((r) => r.targetId)).toEqual([person.id]);
    expect((await auditRows("user.activate")).map((r) => r.targetId)).toEqual([person.id]);
  });

  it("S5 403/401 — an admin without users:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();

    expectError(await call("POST", `/admin/users/${person.id}/activate`, weak.cookie), 403);
    expect((await call("POST", `/admin/users/${person.id}/activate`)).statusCode).toBe(401);
  });
});

/**
 * M81 T81.20: closing and opening an OPERATOR's account takes rank.
 *
 * Three operators of three ranks, and every one of them holds `users:manage`:
 * a developer (100), a super-admin (80) and a minted role (40). What differs
 * between two actors in any scenario below is the LEVEL alone, so a 403 here
 * cannot have come from the permission gate (the mistake #817's S3b records).
 * And every refusal is paired with the same request from an actor who does
 * outrank the target: a guard that refused everybody would pass the first half.
 */
const RANK_REFUSAL = "role.cannot_act_on_role_at_or_above_your_level";

/** An operator holding a session a sign-in would have issued. */
async function signedIn<T extends { id: string }>(operator: T) {
  const pair = await issueTokenPair(app, operator.id, { ipAddress: "10.0.0.7", userAgent: "Edge" });
  return { ...operator, live: `access_token=${pair.accessToken}` };
}

const liveRefreshTokens = (userId: string) =>
  prisma.refreshToken.count({ where: { userId, revokedAt: null } });

const bulkUsers = (cookie: string, action: string, ids: string[]) =>
  call("POST", "/admin/bulk/users", cookie, { action, ids });

describe("POST /admin/users/{id}/deactivate — somebody who outranks you (M81 T81.20)", () => {
  it("🔴 T1 AC1 403 — a junior holding users.block cannot close a senior's account, and their sessions are untouched", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await signedIn(await asAdmin(app, ["users:manage"]));
    const before = await liveRefreshTokens(senior.id);
    expect(before).toBeGreaterThan(0);

    const res = await call("POST", `/admin/users/${senior.id}/deactivate`, junior.cookie);

    expect(expectError(res, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: senior.id }, { status: "ACTIVE" });
    expect(await liveRefreshTokens(senior.id)).toBe(before);
    expect((await call("GET", "/auth/me", senior.live)).statusCode).toBe(200);
    // A refusal is not an act: nothing says the account was closed.
    expect(await auditRows("user.deactivate")).toHaveLength(0);
  });

  it("T2 AC1 403 — the owner of the instance is out of a super-admin's reach, and a peer is out of a peer's", async () => {
    const owner = await asDeveloper(app);
    const senior = await asAdmin(app, ["users:manage"]);
    const peer = await asAdmin(app, ["users:manage"]);

    const up = await call("POST", `/admin/users/${owner.id}/deactivate`, senior.cookie);
    expect(expectError(up, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: owner.id }, { status: "ACTIVE" });

    // `assertOutranks` is strict here as it is on demotion (#817 S3b): equal
    // levels do not act on each other.
    const across = await call("POST", `/admin/users/${peer.id}/deactivate`, senior.cookie);
    expect(expectError(across, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: peer.id }, { status: "ACTIVE" });
  });

  it("T3 AC3 200 — an operator who outranks the target closes it as before, at each of the three ranks", async () => {
    const owner = await asDeveloper(app);
    const senior = await signedIn(await asAdmin(app, ["users:manage"]));
    const junior = await signedIn(await asAdminWithCapability(app, ["users:manage"]));

    // The request AC1 refused, from the other side of the same pair.
    const down = await call("POST", `/admin/users/${junior.id}/deactivate`, senior.cookie);
    expect(down.statusCode).toBe(200);
    expect(down.json().user.status).toBe("DISABLED");
    await expectPersisted("user", { id: junior.id }, { status: "DISABLED" });
    expect(await liveRefreshTokens(junior.id)).toBe(0);
    expect((await call("GET", "/auth/me", junior.live)).statusCode).toBe(401);

    const top = await call("POST", `/admin/users/${senior.id}/deactivate`, owner.cookie);
    expect(top.statusCode).toBe(200);
    await expectPersisted("user", { id: senior.id }, { status: "DISABLED" });
    expect(await liveRefreshTokens(senior.id)).toBe(0);
  });

  it("T4 AC4 200 — a customer's account is anybody's who holds users.block, whatever their rank", async () => {
    // The lowest-ranked of the three, so a rule that compared the actor's level
    // with something a customer does not have would refuse here first.
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("POST", `/admin/users/${person.id}/deactivate`, junior.cookie);

    expect(res.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { status: "DISABLED" });
    expect(await liveRefreshTokens(person.id)).toBe(0);
  });

  it("T5 AC4 — the rule reads the grants, not the panel door: a demoted senior is still a senior", async () => {
    // Demotion keeps the grants (#817), so `User.role` says CUSTOMER about an
    // account that is a super-admin again the day it is promoted. A rule keyed
    // on the column would let a junior disable it in between.
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    await prisma.user.update({ where: { id: senior.id }, data: { role: "CUSTOMER" } });

    const res = await call("POST", `/admin/users/${senior.id}/deactivate`, junior.cookie);

    expect(expectError(res, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: senior.id }, { status: "ACTIVE" });
  });

  it("T6 AC5 409 — the self refusal answers as before, and before the rank rule", async () => {
    // Nobody outranks themselves, so the rank rule would refuse this too, with
    // a 403. The key is what says which rule answered.
    const senior = await asAdmin(app, ["users:manage"]);
    await asAdmin(app, ["users:manage"]);

    const res = await call("POST", `/admin/users/${senior.id}/deactivate`, senior.cookie);

    expect(expectError(res, 409).key).toBe("user.no_self_deactivate");
    await expectPersisted("user", { id: senior.id }, { status: "ACTIVE" });
  });

  it("T7 AC5 409 — the last holder of the instance grant answers as before, to an operator who outranks them", async () => {
    // The floor is about the GRANT and the rank rule about the LEVEL, so they
    // are told apart by a holder of `instance:manage` ranked BELOW the actor:
    // the rank rule lets the request through and the floor refuses it.
    const senior = await asAdmin(app, ["users:manage"]);
    const keyHolder = await asAdminWithCapability(app, ["instance:manage"]);

    const res = await call("POST", `/admin/users/${keyHolder.id}/deactivate`, senior.cookie);

    expect(expectError(res, 409).key).toBe("user.last_instance_admin");
    await expectPersisted("user", { id: keyHolder.id }, { status: "ACTIVE" });
  });

  it("🔴 T8 AC2 — through the bulk action, the senior's row fails with the same key and the others succeed", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await signedIn(await asAdmin(app, ["users:manage"]));
    const person = await signedInCustomer();
    const other = await signedInCustomer();
    const before = await liveRefreshTokens(senior.id);

    const res = await bulkUsers(junior.cookie, "deactivate", [person.id, senior.id, other.id]);

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      succeeded: number;
      failed: number;
      results: { id: string; ok: boolean; errorKey?: string }[];
    };
    expect(body).toMatchObject({ succeeded: 2, failed: 1 });
    expect(body.results.map((r) => [r.id, r.ok, r.errorKey ?? null])).toEqual([
      [person.id, true, null],
      [senior.id, false, RANK_REFUSAL],
      [other.id, true, null],
    ]);
    await expectPersisted("user", { id: person.id }, { status: "DISABLED" });
    await expectPersisted("user", { id: other.id }, { status: "DISABLED" });
    await expectPersisted("user", { id: senior.id }, { status: "ACTIVE" });
    expect(await liveRefreshTokens(senior.id)).toBe(before);
  });

  it("T9 AC2/AC3 — the same batch from an operator who outranks all three closes all three", async () => {
    const owner = await asDeveloper(app);
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await bulkUsers(owner.cookie, "deactivate", [person.id, senior.id, junior.id]);

    expect(res.json()).toMatchObject({ succeeded: 3, failed: 0 });
    for (const id of [person.id, senior.id, junior.id]) {
      await expectPersisted("user", { id }, { status: "DISABLED" });
    }
  });
});

describe("POST /admin/users/{id}/activate — somebody who outranks you (M81 T81.20)", () => {
  const disable = (id: string) =>
    prisma.user.update({ where: { id }, data: { status: "DISABLED" } });

  it("🔴 T1 403 — a junior cannot reopen the account of a senior somebody closed on purpose", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    await disable(senior.id);

    const res = await call("POST", `/admin/users/${senior.id}/activate`, junior.cookie);

    expect(expectError(res, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: senior.id }, { status: "DISABLED" });
    expect(await auditRows("user.activate")).toHaveLength(0);
  });

  it("T2 200 — an operator who outranks the target reopens it, and a customer's is anybody's", async () => {
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const person = await asUser(app);
    await disable(junior.id);
    await disable(person.id);

    const down = await call("POST", `/admin/users/${junior.id}/activate`, senior.cookie);
    expect(down.statusCode).toBe(200);
    await expectPersisted("user", { id: junior.id }, { status: "ACTIVE" });

    // The junior, open again, on a customer: the lowest rank is enough.
    const customer = await call(
      "POST",
      `/admin/users/${person.id}/activate`,
      await freshCookieFor(junior.id),
    );
    expect(customer.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { status: "ACTIVE" });
  });

  it("T3 — the bulk action: the senior's row fails with the same key and the customer's succeeds", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);
    await disable(senior.id);
    await disable(person.id);

    const res = await bulkUsers(junior.cookie, "reactivate", [senior.id, person.id]);

    expect(
      (res.json() as { results: { id: string; ok: boolean; errorKey?: string }[] }).results.map(
        (r) => [r.id, r.ok, r.errorKey ?? null],
      ),
    ).toEqual([
      [senior.id, false, RANK_REFUSAL],
      [person.id, true, null],
    ]);
    await expectPersisted("user", { id: senior.id }, { status: "DISABLED" });
    await expectPersisted("user", { id: person.id }, { status: "ACTIVE" });
  });
});

/**
 * The M81 review's A1, and #1418: four more acts on an OPERATOR's account that
 * compared nothing but the permission.
 *
 * The same three operators as T81.20 above, every one holding `users:manage`,
 * so a 403 below is the level and nothing else; and every refusal is paired
 * with the same request from an actor who outranks the target, or with the
 * same actor on an account that holds no role.
 */
describe("PATCH /admin/users/{id}/email — somebody who outranks you (M81 review A1)", () => {
  it("🔴 A1-E1 403 — a junior cannot move a senior's account to an address of their own, vouched or not, and nobody is told", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await signedIn(await asAdmin(app, ["users:manage"]));
    const before = await prisma.user.findUniqueOrThrow({ where: { id: senior.id } });

    // The takeover the review describes: the address is the junior's, and
    // `markVerified` makes it a way in at once.
    const vouched = await call("PATCH", `/admin/users/${senior.id}/email`, junior.cookie, {
      email: "junior-owns-this@example.test",
      markVerified: true,
    });
    const plain = await call("PATCH", `/admin/users/${senior.id}/email`, junior.cookie, {
      email: "junior-owns-this@example.test",
    });
    const removed = await call("PATCH", `/admin/users/${senior.id}/email`, junior.cookie, {
      email: null,
    });

    for (const res of [vouched, plain, removed])
      expect(expectError(res, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted(
      "user",
      { id: senior.id },
      { email: before.email, emailVerifiedAt: before.emailVerifiedAt },
    );
    // A refusal is not an act: no notice to the old address, no row in the log.
    expect(notifications()).toEqual([]);
    expect(await auditRows("user.email_change")).toHaveLength(0);
    expect((await call("GET", "/auth/me", senior.live)).statusCode).toBe(200);
  });

  it("A1-E2 200 — the same request from an operator who outranks the target moves it, at each rank", async () => {
    const owner = await asDeveloper(app);
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);

    const down = await call("PATCH", `/admin/users/${junior.id}/email`, senior.cookie, {
      email: "moved-junior@example.test",
      markVerified: true,
    });
    expect(down.statusCode).toBe(200);
    await expectPersisted("user", { id: junior.id }, { email: "moved-junior@example.test" });

    const top = await call("PATCH", `/admin/users/${senior.id}/email`, owner.cookie, {
      email: "moved-senior@example.test",
    });
    expect(top.statusCode).toBe(200);
    await expectPersisted("user", { id: senior.id }, { email: "moved-senior@example.test" });
    expect(await auditRows("user.email_change")).toHaveLength(2);
  });

  it("A1-E3 — a peer is refused as a senior is, and a demoted senior is still a senior", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    const peer = await asAdmin(app, ["users:manage"]);
    const demoted = await asAdmin(app, ["users:manage"]);
    await prisma.user.update({ where: { id: demoted.id }, data: { role: "CUSTOMER" } });

    const across = await call("PATCH", `/admin/users/${peer.id}/email`, senior.cookie, {
      email: "peer-moved@example.test",
    });
    expect(expectError(across, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: peer.id }, { email: peer.email });

    // The grants are read, not `User.role` (T81.20's T5).
    const kept = await call("PATCH", `/admin/users/${demoted.id}/email`, junior.cookie, {
      email: "demoted-moved@example.test",
    });
    expect(expectError(kept, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted("user", { id: demoted.id }, { email: demoted.email });
  });

  it("A1-E4 200 — a customer's address is anybody's who holds users.edit, and an operator's own is their own", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const person = await asUser(app);

    const customer = await call("PATCH", `/admin/users/${person.id}/email`, junior.cookie, {
      email: "customer-corrected@example.test",
    });
    expect(customer.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { email: "customer-corrected@example.test" });

    // Nobody outranks themselves; the route had no self refusal and gains none.
    const own = await call("PATCH", `/admin/users/${junior.id}/email`, junior.cookie, {
      email: "junior-own-new@example.test",
    });
    expect(own.statusCode).toBe(200);
    await expectPersisted("user", { id: junior.id }, { email: "junior-own-new@example.test" });
  });
});

describe("PATCH /admin/users/{id} — the phone of somebody who outranks you (M81 review A1)", () => {
  const SENIOR_PHONE = "+989121110001";
  const JUNIOR_HOLDS = "+989121110002";

  it("🔴 A1-P1 403 — a junior cannot move a senior's number, or clear it; the same junior still corrects the senior's name", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"], { phone: SENIOR_PHONE });

    const moved = await call("PATCH", `/admin/users/${senior.id}`, junior.cookie, {
      firstName: "Renamed",
      phone: JUNIOR_HOLDS,
    });
    expect(expectError(moved, 403).key).toBe(RANK_REFUSAL);
    const cleared = await call("PATCH", `/admin/users/${senior.id}`, junior.cookie, {
      phone: null,
    });
    expect(expectError(cleared, 403).key).toBe(RANK_REFUSAL);
    // Nothing of the refused request was written, the name included.
    const row = await prisma.user.findUniqueOrThrow({ where: { id: senior.id } });
    expect([row.phone, row.firstName === "Renamed"]).toEqual([SENIOR_PHONE, false]);
    expect(await auditRows("user.update")).toHaveLength(0);

    // The other direction of the same rule, by the same actor on the same
    // account: a request that changes no number compares no rank, whether it
    // leaves the number out or repeats it.
    const named = await call("PATCH", `/admin/users/${senior.id}`, junior.cookie, {
      firstName: "Corrected",
    });
    expect(named.statusCode).toBe(200);
    const repeated = await call("PATCH", `/admin/users/${senior.id}`, junior.cookie, {
      lastName: "Also",
      phone: SENIOR_PHONE,
    });
    expect(repeated.statusCode).toBe(200);
    await expectPersisted(
      "user",
      { id: senior.id },
      { firstName: "Corrected", lastName: "Also", phone: SENIOR_PHONE },
    );
  });

  it("A1-P2 200 — an operator who outranks the target moves the number; a customer's is anybody's; an operator's own is their own", async () => {
    // A new number waits for the code sent to it (#252), which needs a way to send it.
    const { setFeature } = await import("../../helpers/features.js");
    await setFeature("sms_notifications", true);
    await prisma.notificationChannel.create({
      data: {
        name: "sms-a1",
        type: "SMS_TWILIO",
        isActive: true,
        destinationMatch: [],
        config: {},
      },
    });
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const person = await asUser(app);

    const down = await call("PATCH", `/admin/users/${junior.id}`, senior.cookie, {
      phone: "+989121110003",
    });
    expect(down.statusCode).toBe(200);
    await expectPersisted("user", { id: junior.id }, { pendingPhone: "+989121110003" });

    const customer = await call("PATCH", `/admin/users/${person.id}`, junior.cookie, {
      phone: "+989121110004",
    });
    expect(customer.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { pendingPhone: "+989121110004" });

    const own = await call("PATCH", `/admin/users/${junior.id}`, junior.cookie, {
      phone: "+989121110005",
    });
    expect(own.statusCode).toBe(200);
    await expectPersisted("user", { id: junior.id }, { pendingPhone: "+989121110005" });
  });
});

describe("POST /admin/users/{id}/sessions/revoke-all — somebody who outranks you (M81 review A1)", () => {
  it("🔴 A1-S1 403 — a junior cannot sign a senior out, all at once or one session at a time", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await signedIn(await asAdmin(app, ["users:manage"]));
    const before = await liveRefreshTokens(senior.id);
    expect(before).toBeGreaterThan(0);
    const session = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: senior.id, revokedAt: null },
    });

    const all = await call("POST", `/admin/users/${senior.id}/sessions/revoke-all`, junior.cookie);
    const one = await call(
      "DELETE",
      `/admin/users/${senior.id}/sessions/${session.id}`,
      junior.cookie,
    );

    expect(expectError(all, 403).key).toBe(RANK_REFUSAL);
    expect(expectError(one, 403).key).toBe(RANK_REFUSAL);
    expect(await liveRefreshTokens(senior.id)).toBe(before);
    expect((await call("GET", "/auth/me", senior.live)).statusCode).toBe(200);
    expect(notifications()).toEqual([]);
    expect(await auditRows("user.sessions_revoke_all")).toHaveLength(0);
    expect(await auditRows("user.session_revoke")).toHaveLength(0);
  });

  it("A1-S2 200 — an operator who outranks the target signs them out, by either route", async () => {
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await signedIn(await asAdminWithCapability(app, ["users:manage"]));
    const other = await signedIn(await asAdminWithCapability(app, ["users:manage"]));
    const session = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: other.id, revokedAt: null },
    });

    const all = await call("POST", `/admin/users/${junior.id}/sessions/revoke-all`, senior.cookie);
    expect(all.statusCode).toBe(200);
    expect(all.json().revoked).toBeGreaterThan(0);
    expect(await liveRefreshTokens(junior.id)).toBe(0);

    const one = await call(
      "DELETE",
      `/admin/users/${other.id}/sessions/${session.id}`,
      senior.cookie,
    );
    expect(one.statusCode).toBe(200);
    expect(await liveRefreshTokens(other.id)).toBe(0);
  });

  it("A1-S3 200 — a customer's sessions are anybody's who holds users.edit, and an operator's own are their own", async () => {
    const junior = await signedIn(await asAdminWithCapability(app, ["users:manage"]));
    const person = await signedInCustomer();

    const customer = await call(
      "POST",
      `/admin/users/${person.id}/sessions/revoke-all`,
      junior.cookie,
    );
    expect(customer.statusCode).toBe(200);
    expect(await liveRefreshTokens(person.id)).toBe(0);

    const own = await call("POST", `/admin/users/${junior.id}/sessions/revoke-all`, junior.cookie);
    expect(own.statusCode).toBe(200);
    expect(await liveRefreshTokens(junior.id)).toBe(0);
  });
});

describe("DELETE /admin/users/{id} — somebody who outranks you (#1418)", () => {
  const erased = async (id: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { id } })).deletedAt !== null;

  it("🔴 A1-D1 403 — a junior holding users.destroy cannot erase a senior, and nothing of the account is removed", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await signedIn(await asAdmin(app, ["users:manage"]));
    const before = await liveRefreshTokens(senior.id);

    const res = await call("DELETE", `/admin/users/${senior.id}`, junior.cookie);

    expect(expectError(res, 403).key).toBe(RANK_REFUSAL);
    await expectPersisted(
      "user",
      { id: senior.id },
      { status: "ACTIVE", deletedAt: null, email: senior.email },
    );
    expect(await liveRefreshTokens(senior.id)).toBe(before);
    expect(await roleKeysOf(senior.id)).not.toEqual([]);
    expect((await call("GET", "/auth/me", senior.live)).statusCode).toBe(200);
    expect(await auditRows("user.delete")).toHaveLength(0);
  });

  it("A1-D2 403 — the owner of the instance is out of a super-admin's reach, a peer out of a peer's, a demoted senior out of a junior's", async () => {
    const owner = await asDeveloper(app);
    const senior = await asAdmin(app, ["users:manage"]);
    const peer = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const demoted = await asAdmin(app, ["users:manage"]);
    await prisma.user.update({ where: { id: demoted.id }, data: { role: "CUSTOMER" } });

    for (const [target, actor] of [
      [owner, senior],
      [peer, senior],
      [demoted, junior],
    ] as const) {
      const res = await call("DELETE", `/admin/users/${target.id}`, actor.cookie);
      expect(expectError(res, 403).key).toBe(RANK_REFUSAL);
      expect(await erased(target.id)).toBe(false);
    }
  });

  it("A1-D3 204 — an operator who outranks the target erases it as before, and a customer is anybody's who holds users.destroy", async () => {
    const owner = await asDeveloper(app);
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await signedIn(await asAdminWithCapability(app, ["users:manage"]));
    const victim = await asAdminWithCapability(app, ["users:manage"]);
    const person = await signedInCustomer();

    // The request D1 refused, from the other side of the same pair.
    const down = await call("DELETE", `/admin/users/${victim.id}`, senior.cookie);
    expect(down.statusCode).toBe(204);
    expect(await erased(victim.id)).toBe(true);

    const customer = await call("DELETE", `/admin/users/${person.id}`, junior.cookie);
    expect(customer.statusCode).toBe(204);
    expect(await erased(person.id)).toBe(true);
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(401);

    const top = await call("DELETE", `/admin/users/${senior.id}`, owner.cookie);
    expect(top.statusCode).toBe(204);
    expect(await erased(senior.id)).toBe(true);
  });

  it("A1-D4 409 — the self refusal answers as before and before the rank rule, and the last holder of the instance grant answers as before to an operator who outranks them", async () => {
    const senior = await asAdmin(app, ["users:manage"]);
    await asAdmin(app, ["users:manage"]);

    const own = await call("DELETE", `/admin/users/${senior.id}`, senior.cookie);
    expect(expectError(own, 409).key).toBe("user.no_self_delete");

    // Ranked BELOW the actor, so the rank rule lets the request through and
    // the floor is what refuses it (T81.20's T7).
    const keyHolder = await asAdminWithCapability(app, ["instance:manage"]);
    const floor = await call("DELETE", `/admin/users/${keyHolder.id}`, senior.cookie);
    expect(expectError(floor, 409).key).toBe("user.last_instance_admin");
    expect(await erased(keyHolder.id)).toBe(false);
    expect(await erased(senior.id)).toBe(false);
  });

  it("🔴 A1-D5 — through the bulk action, the senior's row fails with the same key and the others are erased", async () => {
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);
    const other = await asUser(app);

    const res = await bulkUsers(junior.cookie, "delete", [person.id, senior.id, other.id]);

    expect(res.statusCode).toBe(200);
    expect(
      (res.json() as { results: { id: string; ok: boolean; errorKey?: string }[] }).results.map(
        (r) => [r.id, r.ok, r.errorKey ?? null],
      ),
    ).toEqual([
      [person.id, true, null],
      [senior.id, false, RANK_REFUSAL],
      [other.id, true, null],
    ]);
    expect([await erased(person.id), await erased(senior.id), await erased(other.id)]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("A1-D6 — the same batch from an operator who outranks all three erases all three", async () => {
    const owner = await asDeveloper(app);
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const person = await asUser(app);

    const res = await bulkUsers(owner.cookie, "delete", [person.id, senior.id, junior.id]);

    expect(res.json()).toMatchObject({ succeeded: 3, failed: 0 });
    for (const id of [person.id, senior.id, junior.id]) expect(await erased(id)).toBe(true);
  });

  it("A1-D7 — the system taking back an account it made (a recipe's rollback) is not an operator and compares no rank", async () => {
    const senior = await asAdmin(app, ["users:manage"]);
    await asAdmin(app, ["users:manage"]);
    const { deleteUserForAdmin } = await import("../../../src/services/user/admin-user.service.js");
    const { SYSTEM_ACTOR_ID } = await import("../../../src/services/history/constants.js");

    await deleteUserForAdmin(senior.id, SYSTEM_ACTOR_ID);

    expect(await erased(senior.id)).toBe(true);
  });
});

describe("PATCH /admin/users/{id}/role — the panel door, not the keys behind it", () => {
  const strongPassword = "a-strong-fixture-password-1!";

  /**
   * The promoter chose the password, so the promoted person signs in with it
   * once and must choose their own before anything else (IDEA-71.1): until
   * then the door answers 403 `PASSWORD_CHANGE_REQUIRED`. The change ends the
   * account's other sessions (#805), and this cookie carries no refresh token to
   * name itself by, so the answer is a new session.
   */
  async function chooseOwnPassword(
    userId: string,
    cookie: string,
    current: string,
  ): Promise<string> {
    expect((await call("GET", "/admin/me", cookie)).json().error.code).toBe(
      "PASSWORD_CHANGE_REQUIRED",
    );
    const changed = await call("PATCH", "/admin/auth/me", cookie, {
      currentPassword: current,
      newPassword: "the-promoted-persons-own-password-3!",
    });
    expect(changed.statusCode).toBe(200);
    return freshCookieFor(userId);
  }

  it("🔴 S1 200 — promotion opens the door and grants NOTHING (AC 1)", async () => {
    // The criterion worries that an admin might grant a capability they do not
    // hold. Through this endpoint nobody can grant any capability at all: since
    // #537 access is the set of ROLES a person holds, and a promotion writes
    // `role: "ADMIN"` and a password without touching `RoleAssignment`.
    //
    // Both halves are asserted, because only together do they say what the
    // endpoint does: the panel answers, and every gated route refuses.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);

    const res = await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "ADMIN",
      password: strongPassword,
    });

    expect(res.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { role: "ADMIN" });
    expect(await prisma.roleAssignment.count({ where: { userId: person.id } })).toBe(0);

    const theirs = await chooseOwnPassword(
      person.id,
      await freshCookieFor(person.id),
      strongPassword,
    );
    expect((await call("GET", "/admin/me", theirs)).statusCode).toBe(200);
    expect((await call("GET", "/admin/users/", theirs)).statusCode).toBe(403);
    expect((await call("GET", "/admin/settings/", theirs)).statusCode).toBe(403);
  });

  it("S2 400 — promoting without a password is refused", async () => {
    // An admin signs in with a password and a customer has none, so a promotion
    // without one would create an account that cannot use the door it was just
    // given. `acceptPassword` puts it through the same policy an admin's own
    // change goes through — a password set FOR somebody is not a lesser one.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);

    const res = await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "ADMIN",
    });

    expectError(res, 400);
    await expectPersisted("user", { id: person.id }, { role: "CUSTOMER" });
  });

  it("S3 — demotion keeps the grants, and the answer says so (#817)", async () => {
    // Demote, then re-promote with a BRAND NEW password and no grants of any
    // kind — and every capability comes back. The operator believes they made a
    // blank admin; they restored the previous one.
    //
    // The behaviour is UNCHANGED and deliberately so (§9.8): dropping the
    // assignments would turn this coarse flip into a grant-stripping path with
    // no rank guard, doing silently what `PUT /admin/users/{id}/roles` refuses
    // outright. What changed is that the answer and the audit row now say which
    // of the two things happened, in both directions.
    //
    // 🔴 The actor is a DEVELOPER now. `asAdmin(app, ["users:manage"])` resolves
    // to super_admin, which is also what `["settings:manage"]` resolves to —
    // equal levels, and demotion now requires strictly outranking.
    const actor = await asDeveloper(app);
    const victim = await asAdmin(app, ["settings:manage"]);
    expect((await call("GET", "/admin/settings/", victim.cookie)).statusCode).toBe(200);
    // Read rather than named: `asAdmin` MINTS a role at the system role's level
    // instead of assigning the system role itself, so the key is generated. The
    // claim is "the grants that were there are the grants reported", and naming
    // a literal here would be a claim about the fixture.
    const held = await roleKeysOf(victim.id);
    expect(held).toHaveLength(1);

    const demoted = await call("PATCH", `/admin/users/${victim.id}/role`, actor.cookie, {
      role: "CUSTOMER",
    });
    // The answer names what survived. Without this the operator can only find
    // out by reading `RoleAssignment` directly, which is the whole defect.
    expect(demoted.json().roleKeys).toEqual(held);
    expect((await auditRows("user.role_change")).at(-1)?.metadata).toMatchObject({
      role: "CUSTOMER",
      roleKeys: held,
    });

    // The credential is gone and the grant is not.
    const row = await prisma.user.findUnique({ where: { id: victim.id } });
    expect(row).toMatchObject({ role: "CUSTOMER", passwordHash: null });
    expect(await prisma.roleAssignment.count({ where: { userId: victim.id } })).toBe(1);
    // Inert while they are a customer — the 403 is real, and is why this is a
    // surprise rather than a hole.
    expect((await call("GET", "/admin/settings/", victim.cookie)).statusCode).toBe(403);

    const repromoted = await call("PATCH", `/admin/users/${victim.id}/role`, actor.cookie, {
      role: "ADMIN",
      password: "a-completely-different-password-2!",
    });
    // The same field, in the other direction: an operator who reads this cannot
    // believe they created a blank administrator.
    expect(repromoted.json().roleKeys).toEqual(held);

    const restored = await chooseOwnPassword(
      victim.id,
      await freshCookieFor(victim.id),
      "a-completely-different-password-2!",
    );
    expect((await call("GET", "/admin/settings/", restored)).statusCode).toBe(200);
    expect((await call("GET", "/admin/me", restored)).json().capabilities).toContain(
      "settings:manage",
    );
  });

  it("S4 409 — an operator cannot demote themselves, and that is not the last-admin rule", async () => {
    // 🔴 Written with one admin first, and it was green for the wrong reason:
    // the only admin in the fixture is also the LAST admin, so removing the
    // self-demotion guard entirely still produced a 409 from the other rule.
    // A second admin is what separates the two hypotheses — with somebody else
    // holding the door open, a 409 here can only be the self rule.
    const admin = await asAdmin(app, ["users:manage"]);
    const junior = await asAdmin(app, ["content:manage"]);
    expect(
      await prisma.user.count({ where: { role: "ADMIN", status: "ACTIVE", deletedAt: null } }),
    ).toBeGreaterThan(1);

    const own = await call("PATCH", `/admin/users/${admin.id}/role`, admin.cookie, {
      role: "CUSTOMER",
    });

    expectError(own, 409);
    await expectPersisted("user", { id: admin.id }, { role: "ADMIN" });
    // Non-vacuity from the other side: the same request against somebody the
    // actor OUTRANKS succeeds, so the 409 is about who is asking and not about
    // the rule being unreachable.
    //
    // 🔴 An equal-ranked colleague no longer works for this, and that is the
    // point of S3b rather than a fixture inconvenience: the first version of
    // this line used one, and the 200 it expected became a 403.
    expect(
      (
        await call("PATCH", `/admin/users/${junior.id}/role`, admin.cookie, {
          role: "CUSTOMER",
        })
      ).statusCode,
    ).toBe(200);
  });

  it("S3b 403 — a peer cannot demote a peer, and a junior cannot demote a senior (#817 AC 3)", async () => {
    // `PUT /admin/users/{id}/roles` has always refused to let an operator strip
    // a role they do not outrank, because "a level-40 operator must not be able
    // to remove a super-admin's role and then be the most powerful account left
    // standing". Demotion reached the same end by another verb: it leaves the
    // rows and ends the person's ability to use them.
    //
    // \u{1F534} EVERY actor here holds `users:manage`, and that is the design of the
    // scenario rather than an accident. The first version used
    // `asAdmin(app, ["content:manage"])` as the junior — an editor, who cannot
    // call this endpoint at all — so both 403s came from the PERMISSION gate and
    // the scenario stayed green with the rank guard deleted entirely. A
    // permission test can only distinguish permissions that some actor
    // distinguishes; what differs here is the LEVEL alone (40 from
    // `asAdminWithCapability`, 80 from `asAdmin`).
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const senior = await asAdmin(app, ["users:manage"]);
    const peer = await asAdmin(app, ["users:manage"]);

    // Junior → senior: refused on rank, having passed the permission gate.
    expectError(
      await call("PATCH", `/admin/users/${senior.id}/role`, junior.cookie, { role: "CUSTOMER" }),
      403,
    );
    await expectPersisted("user", { id: senior.id }, { role: "ADMIN" });

    // Peer → peer: also refused. `assertOutranks` is strict, exactly as it is on
    // the grant surface, so equal levels do not act on each other.
    expectError(
      await call("PATCH", `/admin/users/${peer.id}/role`, senior.cookie, { role: "CUSTOMER" }),
      403,
    );
    await expectPersisted("user", { id: peer.id }, { role: "ADMIN" });
  });

  it("S3c 200 — a demotion the actor outranks still goes through", async () => {
    // The counter-test, and the non-vacuity proof for S3b: this junior holds the
    // SAME capability and was refused there for being level 40 alone, so a guard
    // that refused every demotion would satisfy S3b while leaving the instance
    // unable to take anybody's access away.
    const senior = await asAdmin(app, ["users:manage"]);
    const junior = await asAdminWithCapability(app, ["users:manage"]);
    const held = await roleKeysOf(junior.id);

    const res = await call("PATCH", `/admin/users/${junior.id}/role`, senior.cookie, {
      role: "CUSTOMER",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().roleKeys).toEqual(held);
    expect(held).toHaveLength(1);
  });

  it("S5 200 — asking for the role somebody already has is a no-op, not an error", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);

    const res = await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "CUSTOMER",
    });

    expect(res.statusCode).toBe(200);
    await expectPersisted("user", { id: person.id }, { role: "CUSTOMER", passwordHash: null });
  });

  it("S6 404 — an unknown id, and no credential material in any answer (AC 4)", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);

    expectError(
      await call("PATCH", "/admin/users/usr_nobody/role", admin.cookie, { role: "CUSTOMER" }),
      404,
    );
    const promoted = await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "ADMIN",
      password: strongPassword,
    });
    expectNoPii(promoted.json());
    expect(promoted.body).not.toContain(strongPassword);
    expect(promoted.body).not.toContain("$argon2");
  });

  it("S7 — the change is audited, naming the actor, the target and the new role", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await asUser(app);

    await call("PATCH", `/admin/users/${person.id}/role`, admin.cookie, {
      role: "ADMIN",
      password: strongPassword,
    });

    const rows = await auditRows("user.role_change");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: person.id, actorId: admin.id });
    expect(rows[0]!.metadata).toMatchObject({ role: "ADMIN" });
    expect(JSON.stringify(rows[0])).not.toContain(strongPassword);
  });

  it("S8 403/401 — an admin without users:manage, and no session", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await asUser(app);

    expectError(
      await call("PATCH", `/admin/users/${person.id}/role`, weak.cookie, { role: "ADMIN" }),
      403,
    );
    expect(
      (await call("PATCH", `/admin/users/${person.id}/role`, undefined, { role: "ADMIN" }))
        .statusCode,
    ).toBe(401);
    await expectPersisted("user", { id: person.id }, { role: "CUSTOMER" });
  });
});

describe("PATCH /admin/users/{id}/email — which address the account answers to", () => {
  it("S1 200 — a corrected address round-trips, and the session survives", async () => {
    // The legitimate case, and the reason the endpoint is shaped this way: the
    // customer is on the phone, their address was mistyped, and signing them
    // out of every device would be a worse outcome than the typo.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "Corrected@Example.Test",
    });

    expect(res.statusCode).toBe(200);
    // Lower-cased on the way in, so the same address in two spellings is one.
    await expectPersisted("user", { id: person.id }, { email: "corrected@example.test" });
    expect((await call("GET", "/auth/me", person.live)).statusCode).toBe(200);
  });

  it("S2 200 — `markVerified` is the operator vouching, and it skips the email", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "known-good@example.test",
      markVerified: true,
    });

    expect(res.json().user.emailVerifiedAt).not.toBeNull();
    expect(notifications().map(([event]) => event)).not.toContain("account.email_verify");
  });

  it("S3 — there is no pending state, and that is now a decision (§9.7)", async () => {
    // Was a 🔴 pin on a defect; it is now a pin on a recorded choice. #816's
    // third suggestion — write `pendingEmail` and swap on verification — was
    // considered and declined in §9.7 of the wave document: it would not close
    // the takeover, because `markVerified` is the operator vouching and an
    // operator who wanted the account would simply pass it, and it would break
    // the case `markVerified` exists for. What #816 asked for instead, and got,
    // is that the act is no longer silent (S5) and the log says where the
    // account went (S6).
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "moved@example.test",
    });

    const row = await prisma.user.findUnique({ where: { id: person.id } });
    expect(row).toMatchObject({ email: "moved@example.test", pendingEmail: null });
    expect(row?.emailVerifiedAt).toBeNull();
  });

  it("S4 — an unverified address signs in as the same account (§9.7)", async () => {
    // The whole sequence, over the real endpoints. `isNewUser: false` and the
    // matching id are the assertions that make it a takeover rather than a
    // registration: whoever holds the new address is now the customer.
    //
    // Still asserted, and no longer marked as a defect. §9.7 answers #816's AC
    // 4: in an OTP-first product, RECEIVING the code is the proof of the
    // address, so `emailVerifiedAt` is not the lever — the lever is who may
    // point the account at an address, which is `users:manage`, and that act is
    // now announced to the old address and recorded with both.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "elsewhere@example.test",
    });
    await call("POST", "/auth/otp/request", undefined, { email: "elsewhere@example.test" });
    const code = (
      mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as
        { code?: string } | undefined
    )?.code;
    const verified = await call("POST", "/auth/otp/verify", undefined, {
      email: "elsewhere@example.test",
      code,
    });

    expect(verified.statusCode).toBe(200);
    expect(verified.json().user.id).toBe(person.id);
    expect(verified.json().isNewUser).toBe(false);
    // Their own name comes back with it, which is what makes the session useful
    // to whoever obtained it.
    expect(verified.json().user.firstName).toBe("Sofia");
  });

  it("S5 — the previous owner is told, at the address they still hold (#816)", async () => {
    // INVERTED. It asserted the whole notification set and found exactly one
    // message, to the new address — and said why that mattered: compare
    // `DELETE /admin/users/{id}/sessions/{sessionId}`, which notifies the
    // customer for a far smaller act, on the grounds that being signed out by
    // somebody else looks exactly like a compromise.
    //
    // Still asserted over the WHOLE set rather than by looking for one named
    // message: the claim is about where messages go, and a check for one event
    // would pass while something else leaked to the wrong address.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const original = (await prisma.user.findUnique({ where: { id: person.id } }))!.email;

    await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "elsewhere@example.test",
    });

    expect(notifications()).toEqual([
      ["account.email_changed_by_support", original],
      ["account.email_verify", "elsewhere@example.test"],
    ]);
  });

  it("S5b — the vouched path tells the old address too", async () => {
    // `markVerified` skips the verification mail, and the first version of the
    // fix put the notice next to the one it skips — so the path an operator
    // would use to take an account over silently would have stayed silent.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const original = (await prisma.user.findUnique({ where: { id: person.id } }))!.email;

    await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "vouched@example.test",
      markVerified: true,
    });

    expect(notifications()).toEqual([["account.email_changed_by_support", original]]);
  });

  it("S6 — the audit says where the account went, and where it came from (#816)", async () => {
    // INVERTED. The destination is the one fact an investigation needs, and it
    // was the one fact absent: the only place it could be read afterwards was
    // the current row, which the same actor can change again.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const original = (await prisma.user.findUnique({ where: { id: person.id } }))!.email;

    await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "elsewhere@example.test",
    });

    const rows = await auditRows("user.email_change");
    // ONE row. The audit used to be written by the controller and is now written
    // by the service; two writes would be two answers to one question.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: person.id, actorId: admin.id });
    expect(rows[0]?.metadata).toMatchObject({
      from: original,
      to: "elsewhere@example.test",
      markVerified: false,
    });
  });

  it("S6b — `markVerified` is separable in the log from a verification mail", async () => {
    // Two different acts with different weight: the operator vouching for an
    // address, and an address being asked to prove itself. A row that recorded
    // only the move could not tell them apart afterwards.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "vouched@example.test",
      markVerified: true,
    });

    expect((await auditRows("user.email_change"))[0]?.metadata).toMatchObject({
      to: "vouched@example.test",
      markVerified: true,
    });
  });

  it("S7 409/400 — an address somebody else holds, and one that is not an address", async () => {
    // The 409 is defended twice — a `findUserByEmail` pre-check, and the
    // column's own unique constraint caught by `isUniqueConstraintViolation`.
    // Removing the pre-check leaves this green, which is correct: the contract
    // is the status code, and both paths deliver it. Recorded so a later reader
    // does not mistake this for coverage of the pre-check specifically.
    const admin = await asAdmin(app, ["users:manage"]);
    const [person, other] = await Promise.all([signedInCustomer(), signedInCustomer()]);
    const taken = (await prisma.user.findUnique({ where: { id: other.id } }))!.email;

    const clash = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: taken,
    });
    const malformed = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "not-an-address",
    });

    expectError(clash, 409, "CONFLICT");
    expectValidationError(malformed, "email");
    await expectPersisted(
      "user",
      { id: other.id },
      { email: taken }, // the address stayed with the person who had it
    );
  });

  it("🔴 S8 — the route carries the metered ceiling, not the deployment default", async () => {
    // One of only two `/admin/users` routes on the metered tier, and its
    // recorded reason is precise: "sends a verification message on an
    // operator's behalf". The ceiling is on the outbound mail, not on the edit
    // — which is also why the bench harness cannot measure this endpoint.
    //
    // From the header rather than by exhausting the budget, on the
    // push-devices precedent: the limiter's state is not reset between tests.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    const res = await call("PATCH", `/admin/users/${person.id}/email`, admin.cookie, {
      email: "metered@example.test",
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["x-ratelimit-limit"]).toBe("30");
  });

  it("S9 404/403/401 — an unknown account, a weak admin, and no session", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();
    const before = (await prisma.user.findUnique({ where: { id: person.id } }))!.email;

    expectError(
      await call("PATCH", "/admin/users/usr_nobody/email", admin.cookie, { email: "x@y.test" }),
      404,
    );
    expectError(
      await call("PATCH", `/admin/users/${person.id}/email`, weak.cookie, { email: "x@y.test" }),
      403,
    );
    expect(
      (await call("PATCH", `/admin/users/${person.id}/email`, undefined, { email: "x@y.test" }))
        .statusCode,
    ).toBe(401);
    await expectPersisted("user", { id: person.id }, { email: before });
  });
});

describe("GET /admin/users/{id}/addresses — the customer's address book", () => {
  it("S1 200 — a page, with the default first", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    await addressFor(person.id, { label: "Office", isDefault: false });
    await addressFor(person.id, { label: "Home", isDefault: true });

    const res = await call("GET", `/admin/users/${person.id}/addresses`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 2, page: 1 });
    expect(res.json().addresses.map((a: { label: string }) => a.label)).toEqual(["Home", "Office"]);
  });

  it("🔴 S2 — a postal address is personal data and no credential material rides with it", async () => {
    // This endpoint exists to show an operator somebody's home address, so
    // `expectNoPii` here is not about the address — it is about what a row
    // built from a Prisma record might drag along beside it.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    await addressFor(person.id, { label: "Home", isDefault: true });

    const res = await call("GET", `/admin/users/${person.id}/addresses`, admin.cookie);

    expectNoPii(res.json());
    expect(res.body).not.toContain("$argon2");
  });

  it("S3 200 — an account with no addresses is an empty page, not a 404", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    expect(
      (await call("GET", `/admin/users/${person.id}/addresses`, admin.cookie)).json(),
    ).toMatchObject({ addresses: [], total: 0 });
  });

  it("S4 404/403/401 — an unknown account, a weak admin, and no session", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();

    expectError(await call("GET", "/admin/users/usr_nobody/addresses", admin.cookie), 404);
    expectError(await call("GET", `/admin/users/${person.id}/addresses`, weak.cookie), 403);
    expect((await call("GET", `/admin/users/${person.id}/addresses`)).statusCode).toBe(401);
  });
});

describe("DELETE /admin/users/{id}/addresses/{addressId} — removing one", () => {
  it("S1 204 — the row is gone and a survivor is promoted to default", async () => {
    // An account left with addresses and no default is the state every checkout
    // has to special-case, so the delete repairs it rather than leaving it.
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const home = await addressFor(person.id, { label: "Home", isDefault: true });
    const office = await addressFor(person.id, { label: "Office", isDefault: false });

    const res = await call(
      "DELETE",
      `/admin/users/${person.id}/addresses/${home.id}`,
      admin.cookie,
    );

    expect(res.statusCode).toBe(204);
    await expectGone("address", { id: home.id });
    await expectPersisted("address", { id: office.id }, { isDefault: true });
  });

  it("S2 204 — deleting the only address leaves the account with none", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const only = await addressFor(person.id, { label: "Home", isDefault: true });

    expect(
      (await call("DELETE", `/admin/users/${person.id}/addresses/${only.id}`, admin.cookie))
        .statusCode,
    ).toBe(204);
    expect(await prisma.address.count({ where: { userId: person.id } })).toBe(0);
  });

  it("🔴 S3 404 — an address belonging to somebody else 404s AND survives", async () => {
    // The status code alone cannot tell a refusal from a delete-then-complain:
    // the ownership check has to run BEFORE the delete, and the victim's row is
    // the only thing that proves it did.
    const admin = await asAdmin(app, ["users:manage"]);
    const [mine, theirs] = await Promise.all([signedInCustomer(), signedInCustomer()]);
    const hers = await addressFor(theirs.id, { label: "Home", isDefault: true });

    const res = await call("DELETE", `/admin/users/${mine.id}/addresses/${hers.id}`, admin.cookie);

    expectError(res, 404);
    await expectPersisted("address", { id: hers.id }, { userId: theirs.id });
  });

  it("S4 404 — an address id that never existed", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();

    expectError(
      await call("DELETE", `/admin/users/${person.id}/addresses/addr_nobody`, admin.cookie),
      404,
    );
  });

  it("S5 — the delete is audited, naming the address that went", async () => {
    const admin = await asAdmin(app, ["users:manage"]);
    const person = await signedInCustomer();
    const home = await addressFor(person.id, { label: "Home", isDefault: true });

    await call("DELETE", `/admin/users/${person.id}/addresses/${home.id}`, admin.cookie);

    const rows = await auditRows("user.address_delete");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: person.id, actorId: admin.id });
    expect(rows[0]!.metadata).toMatchObject({ addressId: home.id });
  });

  it("S6 403/401 — an admin without users:manage, and no session, and the address survives", async () => {
    const weak = await asAdminWithout(app, "users:manage");
    const person = await signedInCustomer();
    const home = await addressFor(person.id, { label: "Home", isDefault: true });

    expectError(
      await call("DELETE", `/admin/users/${person.id}/addresses/${home.id}`, weak.cookie),
      403,
    );
    expect(
      (await call("DELETE", `/admin/users/${person.id}/addresses/${home.id}`)).statusCode,
    ).toBe(401);
    await expectPersisted("address", { id: home.id }, { isDefault: true });
  });
});
