import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asBareAdmin, asUser, ensureSystemRole, giveSystemRole } =
  await import("../helpers/actors.js");
const { hashToken } = await import("../../src/services/organization/invitation.service.js");
const { sweepExpiredGrants } = await import("../../src/services/authz/grant-sweep.service.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");
const { ADMIN_REACH_SETTING } =
  await import("../../src/services/organization/admin-reach.service.js");

/**
 * Back-office reach by invitation (#181 B2, D-011 O2).
 *
 * Accepting an invitation whose role grants anything opens `/admin` to the
 * account; the door closes when its last reason ends. What the open door gives
 * is the membership's capabilities in that organisation and nothing with no
 * organisation named, which is what makes opening it safe
 * (`test/endpoint/_meta/roleless-admin-reach.test.ts` holds the rest).
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await ensureSystemRole("support");
  // The row an install writes; without it the resolver reads no override at all.
  await setReach(true);
});

const unique = () => Math.random().toString(36).slice(2, 10);
const SUPPORT = "role_sys_support";

async function seller() {
  return prisma.organization.create({ data: { key: `seller-${unique()}`, name: "Seller" } });
}

async function invite(organizationId: string, email: string, roleId: string | null) {
  const token = `tok-${unique()}-${unique()}`;
  const row = await prisma.organizationInvitation.create({
    data: {
      organizationId,
      email,
      roleId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  return { token, id: row.id };
}

async function accept(cookie: string, token: string) {
  return app.inject({
    method: "POST",
    url: `/me/organizations/invitations/${token}/accept`,
    headers: { cookie },
  });
}

const roleOf = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id }, select: { role: true } })).role;

const audits = (action: string, targetId: string) =>
  prisma.auditLog.findMany({ where: { action, targetId } });

async function setReach(value: boolean, organizationId?: string) {
  if (organizationId) {
    await prisma.organizationSetting.upsert({
      where: { organizationId_key: { organizationId, key: ADMIN_REACH_SETTING } },
      create: { organizationId, key: ADMIN_REACH_SETTING, value },
      update: { value },
    });
  } else {
    await prisma.setting.upsert({
      where: { key: ADMIN_REACH_SETTING },
      create: {
        key: ADMIN_REACH_SETTING,
        group: "security",
        label: "Reach",
        type: "BOOLEAN",
        value,
      },
      update: { value },
    });
  }
}

/** A customer who accepted a support role in a seller organisation. */
async function invitedOperator() {
  const org = await seller();
  const customer = await asUser(app);
  const { token, id } = await invite(org.id, customer.email, SUPPORT);
  const res = await accept(customer.cookie, token);
  expect(res.statusCode).toBe(200);
  return { org, customer, invitationId: id };
}

describe("accepting an invitation that carries a role", () => {
  it("opens /admin in the acceptance, audited with the invitation", async () => {
    const { org, customer, invitationId } = await invitedOperator();
    expect(await roleOf(customer.id)).toBe("ADMIN");
    const rows = await audits(AuditAction.AccountAdminReachGranted, customer.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ organizationId: org.id });
    expect(rows[0]!.metadata).toMatchObject({ invitationId, cause: "invitation_accepted" });
  });

  it("gives that membership's capabilities with the organisation named, and nothing without it", async () => {
    const { org, customer } = await invitedOperator();
    // `support` holds `cases:manage`: the seller's cases are its work there.
    const there = await app.inject({
      method: "GET",
      url: "/admin/cases/",
      headers: { cookie: customer.cookie, "x-organization": org.key },
    });
    expect(there.statusCode).toBe(200);
    // Only that role's: the seller's accounts are not `support`'s to read.
    const beyond = await app.inject({
      method: "GET",
      url: "/admin/users/",
      headers: { cookie: customer.cookie, "x-organization": org.key },
    });
    expect(beyond.statusCode).toBe(403);
    // With no organisation named the account acts at root, where it holds nothing.
    const nowhere = await app.inject({
      method: "GET",
      url: "/admin/cases/",
      headers: { cookie: customer.cookie },
    });
    expect(nowhere.statusCode).toBe(403);
    const me = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { cookie: customer.cookie },
    });
    expect(me.json().admin).toMatchObject({ role: "ADMIN", roles: [], capabilities: [] });
  });

  it("a role that grants nothing leaves the account as it was", async () => {
    const org = await seller();
    const empty = await prisma.role.create({ data: { key: `empty_${unique()}`, name: "Empty" } });
    const customer = await asUser(app);
    const { token } = await invite(org.id, customer.email, empty.id);
    expect((await accept(customer.cookie, token)).statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
    const plain = await invite((await seller()).id, customer.email, null);
    expect((await accept(customer.cookie, plain.token)).statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
    expect(await audits(AuditAction.AccountAdminReachGranted, customer.id)).toHaveLength(0);
  });

  it("the setting off, on the instance or for the organisation, leaves the account as it was", async () => {
    const customer = await asUser(app);

    await setReach(false);
    const a = await seller();
    expect(
      (await accept(customer.cookie, (await invite(a.id, customer.email, SUPPORT)).token))
        .statusCode,
    ).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");

    // An organisation cannot widen what the instance refused.
    const b = await seller();
    await setReach(true, b.id);
    expect(
      (await accept(customer.cookie, (await invite(b.id, customer.email, SUPPORT)).token))
        .statusCode,
    ).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");

    // It may narrow what the instance allows.
    await setReach(true);
    const c = await seller();
    await setReach(false, c.id);
    expect(
      (await accept(customer.cookie, (await invite(c.id, customer.email, SUPPORT)).token))
        .statusCode,
    ).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
  });
});

describe("what a reach-only operator holds, even with the strongest role", () => {
  // The invitation carries `super_admin` here, which a real inviter could only
  // send with that rank: if this operator stays inside its organisation, every
  // weaker role does.
  async function strongest() {
    await ensureSystemRole("super_admin");
    const a = await seller();
    const b = await seller();
    const customer = await asUser(app);
    const { token } = await invite(a.id, customer.email, "role_sys_super_admin");
    expect((await accept(customer.cookie, token)).statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("ADMIN");
    const team = (organizationId: string) =>
      prisma.department.create({
        data: { organizationId, key: "support", name: { en: "Support" } },
      });
    return { a, b, customer, ownTeam: await team(a.id), otherTeam: await team(b.id) };
  }
  const get = (cookie: string, url: string, organizationKey?: string) =>
    app.inject({
      method: "GET",
      url,
      headers: { cookie, ...(organizationKey ? { "x-organization": organizationKey } : {}) },
    });

  it("acts in its organisation, and reaches no other organisation's records", async () => {
    const { a, b, customer, ownTeam, otherTeam } = await strongest();
    // Positive control: the role is real where the membership is.
    expect((await get(customer.cookie, `/admin/departments/${ownTeam.id}`, a.key)).statusCode).toBe(
      200,
    );
    // Another organisation's record through its own: the same 404 as a missing one.
    expect(
      (await get(customer.cookie, `/admin/departments/${otherTeam.id}`, a.key)).statusCode,
    ).toBe(404);
    // Naming the other organisation: not a member there.
    const elsewhere = await get(customer.cookie, "/admin/departments/", b.key);
    expect(elsewhere.statusCode).toBe(403);
    expect(elsewhere.json().error.key).toBe("authz.organization_unknown_or_not_a_member");
    // Naming none: root, where the account holds nothing.
    expect((await get(customer.cookie, "/admin/departments/")).statusCode).toBe(403);
    expect((await get(customer.cookie, "/admin/users/")).statusCode).toBe(403);
  });

  it("cannot write what belongs to the whole instance, whatever its role grants", async () => {
    const { a, customer } = await strongest();
    const boss = await asAdmin(app);
    const body = { key: "probe_vocab", name: "Probe" };
    const refused = await app.inject({
      method: "POST",
      url: "/admin/taxonomies/",
      headers: { cookie: customer.cookie, "x-organization": a.key },
      payload: body,
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.key).toBe("taxonomy.vocabularies_are_the_instances");
    // Positive control: the same request from the instance's own administrator.
    const allowed = await app.inject({
      method: "POST",
      url: "/admin/taxonomies/",
      headers: { cookie: boss.cookie },
      payload: body,
    });
    expect(allowed.statusCode).toBe(201);
  });
});

describe("an account already in the organisation", () => {
  it("opens by the role the membership already has, not the invitation's", async () => {
    const org = await seller();
    const customer = await asUser(app);
    await prisma.membership.create({
      data: { userId: customer.id, organizationId: org.id, roleId: SUPPORT, status: "INVITED" },
    });
    const { token } = await invite(org.id, customer.email, null);
    expect((await accept(customer.cookie, token)).statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("ADMIN");
  });
});

describe("the door closes with its last reason", () => {
  it("only a door reach opened: an administrator an operator made stays one, password and all", async () => {
    const boss = await asAdmin(app);
    const org = await seller();
    const operator = await asBareAdmin(app);
    await prisma.user.update({
      where: { id: operator.id },
      data: { passwordHash: "argon2-probe" },
    });
    const { token } = await invite(org.id, operator.email, SUPPORT);
    expect((await accept(operator.cookie, token)).statusCode).toBe(200);
    expect(await audits(AuditAction.AccountAdminReachGranted, operator.id)).toHaveLength(0);
    await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${operator.id}`,
      headers: { cookie: boss.cookie },
    });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: operator.id } });
    expect(after).toMatchObject({ role: "ADMIN", passwordHash: "argon2-probe" });
    expect(await audits(AuditAction.AccountAdminReachRevoked, operator.id)).toHaveLength(0);
  });

  it("an operator's own demotion and promotion take the door from reach", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    const setRole = (role: string, password?: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/users/${customer.id}/role`,
        headers: { cookie: boss.cookie },
        payload: { role, ...(password ? { password } : {}) },
      });
    expect((await setRole("CUSTOMER")).statusCode).toBe(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).toMatchObject({
      role: "CUSTOMER",
      adminReachSince: null,
    });
    expect((await setRole("ADMIN", "a-long-promotion-passphrase-91")).statusCode).toBe(200);
    // Made by hand now: the membership ending is no longer a reason to close.
    await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${customer.id}`,
      headers: { cookie: boss.cookie },
    });
    expect(await roleOf(customer.id)).toBe("ADMIN");
  });

  it("closing changes the role and nothing else: a customer's own password stays", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    await prisma.user.update({ where: { id: customer.id }, data: { passwordHash: "argon2-own" } });
    await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${customer.id}`,
      headers: { cookie: boss.cookie },
    });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: customer.id } });
    expect(after).toMatchObject({
      role: "CUSTOMER",
      passwordHash: "argon2-own",
      adminReachSince: null,
    });
  });

  it("an organisation that turns the setting off closes the door at the next change", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    await setReach(false, org.id);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${customer.id}`,
      headers: { cookie: boss.cookie },
      payload: { expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() },
    });
    expect(res.statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
  });

  it("removal closes it, audited; the root role of an operator keeps it open", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${customer.id}`,
      headers: { cookie: boss.cookie },
    });
    expect(res.statusCode).toBeLessThan(300);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
    const rows = await audits(AuditAction.AccountAdminReachRevoked, customer.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: boss.id, organizationId: org.id });
    expect(rows[0]!.metadata).toMatchObject({ cause: "membership_removed" });

    // An operator who also holds a root role stays one.
    const second = await invitedOperator();
    await giveSystemRole(second.customer.id, "editor");
    await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${second.org.id}/members/${second.customer.id}`,
      headers: { cookie: boss.cookie },
    });
    expect(await roleOf(second.customer.id)).toBe("ADMIN");
  });

  it("a suspension closes it and lifting it opens it again", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    const patch = (status: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/organizations/${org.id}/members/${customer.id}`,
        headers: { cookie: boss.cookie },
        payload: { status },
      });
    expect((await patch("SUSPENDED")).statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
    expect((await patch("ACTIVE")).statusCode).toBe(200);
    expect(await roleOf(customer.id)).toBe("ADMIN");
    const revoked = await audits(AuditAction.AccountAdminReachRevoked, customer.id);
    expect(revoked.map((r) => (r.metadata as { cause: string }).cause)).toEqual([
      "membership_suspended",
    ]);
    expect(await audits(AuditAction.AccountAdminReachGranted, customer.id)).toHaveLength(2);
  });

  it("🔴 an organisation set active again opens the door that closed while it was suspended", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    const other = await seller();
    const { token } = await invite(other.id, customer.email, SUPPORT);
    expect((await accept(customer.cookie, token)).statusCode).toBe(200);
    // A member whose role grants nothing: active again, and still no operator.
    const plain = await asUser(app);
    await prisma.membership.create({
      data: { userId: plain.id, organizationId: org.id, status: "ACTIVE" },
    });
    const status = async (value: string) => {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/organizations/${org.id}`,
        headers: { cookie: boss.cookie },
        payload: { status: value },
      });
      expect(res.statusCode, res.body).toBe(200);
    };

    await status("SUSPENDED");
    await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${other.id}/members/${customer.id}`,
      headers: { cookie: boss.cookie },
    });
    // Nothing reaches any more: the one membership left is in a suspended organisation.
    expect(await roleOf(customer.id)).toBe("CUSTOMER");

    await status("ACTIVE");
    expect(await roleOf(customer.id)).toBe("ADMIN");
    expect(await roleOf(plain.id)).toBe("CUSTOMER");
    const granted = await audits(AuditAction.AccountAdminReachGranted, customer.id);
    expect(granted).toHaveLength(2);
    expect(granted.map((row) => (row.metadata as { cause: string }).cause)).toContain(
      "organization_reactivated",
    );
    // The door is the membership's again: the organisation's work is open to them.
    const work = await app.inject({
      method: "GET",
      url: "/admin/cases/",
      headers: { cookie: customer.cookie, "x-organization": org.key },
    });
    expect(work.statusCode).toBe(200);
  });

  it("another organisation that still reaches keeps it open", async () => {
    const boss = await asAdmin(app);
    const { org, customer } = await invitedOperator();
    const other = await seller();
    const { token } = await invite(other.id, customer.email, SUPPORT);
    expect((await accept(customer.cookie, token)).statusCode).toBe(200);
    await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${customer.id}`,
      headers: { cookie: boss.cookie },
    });
    expect(await roleOf(customer.id)).toBe("ADMIN");
  });

  it("expiry closes it, by the sweep, and takes the person's teams there with it", async () => {
    // An instance always has its own administrator; the floor refuses to demote the last one.
    await asAdmin(app);
    const { org, customer } = await invitedOperator();
    const team = await prisma.department.create({
      data: { organizationId: org.id, key: "support", name: { en: "Support" } },
    });
    await prisma.departmentMember.create({ data: { departmentId: team.id, userId: customer.id } });
    await prisma.membership.update({
      where: { userId_organizationId: { userId: customer.id, organizationId: org.id } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await sweepExpiredGrants();
    expect(await roleOf(customer.id)).toBe("CUSTOMER");
    expect(await prisma.departmentMember.count({ where: { userId: customer.id } })).toBe(0);
    const rows = await audits(AuditAction.AccountAdminReachRevoked, customer.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: null });
    expect(rows[0]!.metadata).toMatchObject({ cause: "membership_expired" });
  });
});
