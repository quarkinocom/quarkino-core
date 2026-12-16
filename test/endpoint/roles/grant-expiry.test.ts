import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Time-bounded grants (#150, M34).
 *
 * The owner chose both mechanisms (2026-08-26), and they are tested as the two
 * different claims they are:
 *
 * **The read-time check is the security.** An expired grant stops working at the
 * instant it expires, with no job having run — so every one of those cases is
 * written by moving the DATE into the past rather than by invoking the sweep.
 * A test that swept first and then asserted would prove the sweep, and leave the
 * property the feature actually depends on unproven.
 *
 * **The sweep is the housekeeping.** It gets its own cases: the row goes, the
 * log says so, and running it twice is safe.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin, giveSystemRole } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { sweepExpiredGrants } = await import("../../../src/services/authz/grant-sweep.service.js");
const { effectiveTtlSeconds } = await import("../../../src/lib/cache/capability-cache.js");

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
const hoursFromNow = (h: number) => new Date(Date.now() + h * 60 * 60 * 1000);
const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000);

/** A gated read behind `users:manage`, so a lapsed grant is visible as a 403. */
const USERS = "/admin/users?page=1&pageSize=1";

async function contractor(capabilities: string[], expiresAt: Date | null) {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `r_${unique()}`,
      name: "Contract",
      level: 30,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id, expiresAt } });
  await invalidateUser(actor.id);
  return { ...actor, roleId: role.id };
}

const get = (url: string, cookie: string, organizationKey?: string) =>
  app.inject({
    method: "GET",
    url,
    headers: { cookie, ...(organizationKey ? { "x-organization": organizationKey } : {}) },
  });

describe("the expiry is enforced when it is read, not when a job runs (#150)", () => {
  it("lets a grant work right up to its date, and refuses it after", async () => {
    const person = await contractor(["users:manage"], hoursFromNow(2));
    expect((await get(USERS, person.cookie)).statusCode).toBe(200);

    // Move the DATE, not the clock, and run no sweep: this is the whole claim.
    await prisma.roleAssignment.update({
      where: { userId_roleId: { userId: person.id, roleId: person.roleId } },
      data: { expiresAt: hoursAgo(1) },
    });
    await invalidateUser(person.id);

    expect((await get(USERS, person.cookie)).statusCode).toBe(403);
    // And the row is still there — nothing swept it, and it still does not work.
    expect(await prisma.roleAssignment.count({ where: { userId: person.id } })).toBe(1);
  });

  it("confers no RANK either, so a lapsed contractor stops outranking people", async () => {
    const { resolveActorAuthority } = await import("../../../src/services/authz/guards.js");
    const person = await contractor(["users:manage"], hoursAgo(1));

    const authority = await resolveActorAuthority(person.id);
    expect(authority.level).toBe(0);
    expect([...authority.capabilities]).toEqual([]);
  });

  it("stops imposing its role's 2FA requirement", async () => {
    const { roleKeysOf } = await import("../../../src/services/security/two-factor-policy.js");
    const person = await contractor(["users:manage"], hoursAgo(1));
    expect(await roleKeysOf(person.id)).toEqual([]);
  });

  it("narrows a membership without touching what the row says", async () => {
    const { resolveMemberships } =
      await import("../../../src/services/organization/membership.service.js");
    const person = await asBareAdmin(app);
    const acme = await prisma.organization.create({
      data: { key: `acme-${unique()}`, name: "Acme" },
    });
    await prisma.membership.create({
      data: { userId: person.id, organizationId: acme.id, expiresAt: hoursAgo(1) },
    });

    const memberships = await resolveMemberships(person.id);
    const acmeMembership = memberships.find((m) => m.organizationKey === acme.key)!;
    expect(acmeMembership.declared).toBe("ACTIVE"); // untouched, so extending restores it
    expect(acmeMembership.expired).toBe(true);
    expect(acmeMembership.effective).toBe("SUSPENDED");

    // And it is therefore not a context they can act in.
    const res = await get(USERS, person.cookie, acme.key);
    expect(res.statusCode).toBe(403);
  });

  it("bounds the cached answer to the soonest grant, so it cannot outlive it", () => {
    // The cache's TTL is 60s; a grant ending in 10 is what must win.
    const now = new Date("2026-08-26T10:00:00.000Z");
    expect(effectiveTtlSeconds(new Date("2026-08-26T10:00:10.000Z"), now)).toBe(10);
    expect(effectiveTtlSeconds(new Date("2026-08-26T11:00:00.000Z"), now)).toBe(60);
    expect(effectiveTtlSeconds(null, now)).toBe(60);
  });

  it("treats the instant itself as outside the window, like every other range here", async () => {
    const { isExpired } = await import("../../../src/services/authz/grant-expiry.js");
    const boundary = new Date("2026-08-26T10:00:00.000Z");
    expect(isExpired(boundary, boundary)).toBe(true);
    expect(isExpired(boundary, new Date(boundary.getTime() - 1))).toBe(false);
    expect(isExpired(null, boundary)).toBe(false);
  });
});

describe("the lock-out floor does not accept a grant that ends (#150)", () => {
  /**
   * An operator who may administer roles and does NOT hold the install tier.
   *
   * Level 90, so they outrank the floor-holding role below — guard 2 refuses
   * acting on a role at or above your own, which is why the developer cannot be
   * used as the actor here: they would be editing their own role.
   */
  async function operator() {
    const actor = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: `op_${unique()}`,
        name: "Operator",
        level: 90,
        capabilities: { create: [{ capability: "users:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
    await invalidateUser(actor.id);
    return actor;
  }

  /** A role that grants the floor capability, ranked below the operator. */
  async function floorRole() {
    return prisma.role.create({
      data: {
        key: `floor_${unique()}`,
        name: "Instance admin",
        level: 50,
        capabilities: { create: [{ capability: "instance:manage" }] },
      },
    });
  }

  async function holder(roleId: string) {
    const user = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId } });
    await invalidateUser(user.id);
    return user;
  }

  it("refuses putting an end date on the last instance:manage grant", async () => {
    const actor = await operator();
    const role = await floorRole();
    const only = await holder(role.id);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${only.id}/roles/${role.id}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: hoursFromNow(24).toISOString() },
    });

    // A scheduled lock-out, refused at the moment it is scheduled rather than
    // discovered on the day it happens.
    expect(res.statusCode).toBe(409);
    // And nothing was written: the guard runs inside the transaction.
    const assignment = await prisma.roleAssignment.findUniqueOrThrow({
      where: { userId_roleId: { userId: only.id, roleId: role.id } },
    });
    expect(assignment.expiresAt).toBeNull();
  });

  it("allows it once a SECOND permanent holder exists", async () => {
    const actor = await operator();
    const role = await floorRole();
    const first = await holder(role.id);
    await holder(role.id);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${first.id}/roles/${role.id}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: hoursFromNow(24).toISOString() },
    });

    expect(res.statusCode).toBe(200);
  });

  it("does not count a BOUNDED holder as cover for the floor", async () => {
    const actor = await operator();
    const role = await floorRole();
    const permanent = await holder(role.id);
    const temporary = await holder(role.id);
    // The second holder already ends on Friday, so they are not cover.
    await prisma.roleAssignment.update({
      where: { userId_roleId: { userId: temporary.id, roleId: role.id } },
      data: { expiresAt: hoursFromNow(48) },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${permanent.id}/roles/${role.id}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: hoursFromNow(24).toISOString() },
    });

    // Both would then end, so the instance would lock itself out on Friday.
    expect(res.statusCode).toBe(409);
  });
});

describe("bounding and unbounding a grant through the API (#150)", () => {
  it("reports the window on the administration surface, expired rows included", async () => {
    const actor = await asAdmin(app, []);
    const subject = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: { key: `r_${unique()}`, name: "Temp", level: 10 },
    });
    await prisma.roleAssignment.create({
      data: { userId: subject.id, roleId: role.id, expiresAt: hoursAgo(1) },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${subject.id}/roles`,
      headers: { cookie: actor.cookie },
    });
    const body = res.json() as {
      roles: { id: string; expiresAt: string | null; expired: boolean }[];
    };

    expect(res.statusCode).toBe(200);
    // Shown, not hidden: an operator has to be able to see why access stopped.
    expect(body.roles).toHaveLength(1);
    expect(body.roles[0]!.expired).toBe(true);
    expect(body.roles[0]!.expiresAt).not.toBeNull();
  });

  it("takes the end date off again, and access comes back", async () => {
    const actor = await asAdmin(app, []);
    const person = await contractor(["users:manage"], hoursAgo(1));
    expect((await get(USERS, person.cookie)).statusCode).toBe(403);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${person.id}/roles/${person.roleId}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: null },
    });
    expect(res.statusCode).toBe(200);

    expect((await get(USERS, person.cookie)).statusCode).toBe(200);
  });

  it("keeps an expiry across a wholesale role replace, which never mentioned time", async () => {
    const actor = await asAdmin(app, []);
    const person = await contractor(["users:manage"], hoursFromNow(48));

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${person.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [person.roleId] },
    });
    expect(res.statusCode).toBe(200);

    const assignment = await prisma.roleAssignment.findUniqueOrThrow({
      where: { userId_roleId: { userId: person.id, roleId: person.roleId } },
    });
    // A call that said nothing about time must not hand out a permanent grant.
    expect(assignment.expiresAt).not.toBeNull();
  });

  it("refuses to bound a role ranked at or above the actor's own", async () => {
    const junior = await asBareAdmin(app);
    await giveSystemRole(junior.id, "editor"); // level 40
    const target = await asBareAdmin(app);
    const senior = await prisma.role.create({
      data: { key: `r_${unique()}`, name: "Senior", level: 90 },
    });
    await prisma.roleAssignment.create({ data: { userId: target.id, roleId: senior.id } });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${target.id}/roles/${senior.id}`,
      headers: { cookie: junior.cookie },
      payload: { expiresAt: hoursFromNow(1).toISOString() },
    });
    // `roles.permit` comes from `users:manage`, which an editor does not hold.
    expect([403, 409]).toContain(res.statusCode);
  });

  it("404s on a role the account does not hold", async () => {
    const actor = await asAdmin(app, []);
    const subject = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: { key: `r_${unique()}`, name: "Unheld", level: 10 },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${subject.id}/roles/${role.id}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: null },
    });
    expect(res.statusCode).toBe(404);
  });

  it("bounds a membership through the member endpoint", async () => {
    const actor = await asAdmin(app, []);
    const person = await asBareAdmin(app);
    const acme = await prisma.organization.create({
      data: { key: `acme-${unique()}`, name: "Acme" },
    });
    await prisma.membership.create({ data: { userId: person.id, organizationId: acme.id } });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${acme.id}/members/${person.id}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: hoursFromNow(24).toISOString() },
    });
    const body = res.json() as { member: { expiresAt: string | null; expired: boolean } };

    expect(res.statusCode).toBe(200);
    expect(body.member.expiresAt).not.toBeNull();
    expect(body.member.expired).toBe(false);
  });
});

describe("the sweep is housekeeping, and says so in the log (#150)", () => {
  it("removes the rows whose date has passed and leaves the rest alone", async () => {
    const lapsed = await contractor(["users:manage"], hoursAgo(1));
    const current = await contractor(["users:manage"], hoursFromNow(24));
    const permanent = await contractor(["users:manage"], null);

    const swept = await sweepExpiredGrants();

    expect(swept.assignments).toBe(1);
    expect(await prisma.roleAssignment.count({ where: { userId: lapsed.id } })).toBe(0);
    expect(await prisma.roleAssignment.count({ where: { userId: current.id } })).toBe(1);
    expect(await prisma.roleAssignment.count({ where: { userId: permanent.id } })).toBe(1);
  });

  it("records WHO lost WHAT, with no actor — time did this, not a person", async () => {
    const lapsed = await contractor(["users:manage"], hoursAgo(1));
    await sweepExpiredGrants();

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "authz.grant_expired", targetId: lapsed.id },
    });
    expect(entry.actorId).toBeNull();
    expect(entry.metadata).toMatchObject({ kind: "role_assignment", roleId: lapsed.roleId });
  });

  it("sweeps an expired membership too", async () => {
    const person = await asBareAdmin(app);
    const acme = await prisma.organization.create({
      data: { key: `acme-${unique()}`, name: "Acme" },
    });
    await prisma.membership.create({
      data: { userId: person.id, organizationId: acme.id, expiresAt: hoursAgo(1) },
    });

    const swept = await sweepExpiredGrants();
    expect(swept.memberships).toBe(1);
    expect(
      await prisma.membership.count({ where: { userId: person.id, organizationId: acme.id } }),
    ).toBe(0);
  });

  it("is idempotent — a second run finds nothing", async () => {
    await contractor(["users:manage"], hoursAgo(1));
    expect((await sweepExpiredGrants()).assignments).toBe(1);
    expect((await sweepExpiredGrants()).assignments).toBe(0);
  });
});

describe("the explainer says 'it worked yesterday' (#150 × #151)", () => {
  it("names an expired grant rather than an empty role set", async () => {
    const asker = await asAdmin(app, []);
    const person = await contractor(["users:manage"], hoursAgo(1));

    const res = await app.inject({
      method: "GET",
      url: `/admin/permissions/explain?permission=users.list&userId=${person.id}`,
      headers: { cookie: asker.cookie },
    });
    const body = res.json() as { allowed: boolean; reason: string; reasonLabel: string };

    expect(body.allowed).toBe(false);
    // "This account holds no role" is technically true here, and useless.
    expect(body.reason).toBe("grant_expired");
    expect(body.reasonLabel).toContain("end date");
  });

  it("still says no_grant_covers when nothing ever granted it", async () => {
    const asker = await asAdmin(app, []);
    const person = await contractor(["media:manage"], null);

    const res = await app.inject({
      method: "GET",
      url: `/admin/permissions/explain?permission=users.list&userId=${person.id}`,
      headers: { cookie: asker.cookie },
    });
    expect((res.json() as { reason: string }).reason).toBe("no_grant_covers");
  });
});
