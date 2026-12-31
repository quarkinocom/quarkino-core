import { SYSTEM_ROLES } from "../../../src/services/authz/system-roles.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * T30.67 — the eight membership and invitation endpoints (#636), endpoint by
 * endpoint.
 *
 * ## What was already here
 *
 * `organizations.test.ts` is 791 lines and meets all six acceptance criteria:
 * the invitation tested as a credential (replayed, aimed elsewhere, used after
 * expiry, revoked, piled up), the invitee with no account, the four lock-out
 * refusals, root's protections, and the lifecycle notifications. Nothing there
 * is repeated here.
 *
 * What was missing is the endpoint SHAPE — no describe title is `METHOD /path`,
 * so `conventions.test.ts` mapped none of the eight `INVENTORY.md` rows — and
 * with it the per-endpoint contract: the pagination bounds on the two lists,
 * the unauthenticated case per route, the round-trip on each write, and the
 * cross-organisation id in the SECOND path segment.
 *
 * ## 🔴 #978 — the role handed out is checked for existence and nothing else
 *
 * Found by grepping for the shape behind #965 — a role fetched
 * `select: { id: true }` at a call site that then ASSIGNS it to somebody.
 * `changeMemberRole` and `assertRoleExists` are two more instances, so an
 * organisation admin can give themselves, or anyone they invite, any role on
 * the instance. Measured: their acting capability set becomes that role's,
 * `instance:manage` included.
 *
 * Recorded as a live scenario pinning today's behaviour plus a skipped one
 * asserting the refusal, on each of the two paths — deliberately, because the
 * defect has TWO call sites and guarding one of them is the likely shape of a
 * first attempt. A skip-only record would stay silent through a half-fix.
 *
 * ## The cross-organisation id that is NOT a defect, asserted so it stays that way
 *
 * The interesting attempt on these routes is not another organisation in
 * `{id}` — `assertMayAdministerOrganization` refuses that, and it is covered
 * next door. It is the caller's OWN organisation in `{id}`, which passes that
 * guard, with another organisation's row in the second segment. Every lookup
 * here composes both: `findFirst({ where: { id: invitationId, organizationId } })`
 * and `findFirst({ where: { organizationId, userId } })`. Asserted per endpoint
 * rather than assumed, because the model declares `OrganizationInvitation`
 * `global_` in `scoped-tables.ts`, so the scope scanner never looks at it.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");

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

/**
 * A role minted for this test, never a seeded system one.
 *
 * A system role drags in every other capability, so an actor meant to hold
 * nothing but X would quietly hold everything and every `forbidden` scenario
 * built on it would pass for the wrong reason.
 */
async function role(capabilities: readonly string[], level = 30): Promise<string> {
  const created = await prisma.role.create({
    data: { key: `r_${unique()}`, name: "Role", level },
  });
  if (capabilities.length > 0) {
    await prisma.roleCapability.createMany({
      data: capabilities.map((capability) => ({ roleId: created.id, capability })),
    });
  }
  return created.id;
}

async function account(over: Record<string, unknown> = {}) {
  const user = await prisma.user.create({
    data: { email: `p-${unique()}@x.com`, role: "ADMIN", ...over },
  });
  await invalidateUser(user.id);
  return {
    id: user.id,
    email: user.email,
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
  };
}

const organization = (over: Record<string, unknown> = {}) =>
  prisma.organization.create({ data: { key: `o-${unique()}`, name: "Org", ...over } });

/**
 * An admin placed INSIDE an organisation, which nothing in the shared kit can
 * do: `asAdmin` takes `Partial<UserUncheckedCreateInput>` and the acting
 * organisation comes from `Membership`, which no `User` override reaches.
 *
 * 🔴 `invalidateUser` at the end is not tidiness. Without it the capability
 * cache serves the pre-membership answer, and the scenario fails in the
 * direction that reads as the boundary WORKING — a missing cache bust and a
 * correct refusal are the same 404.
 *
 * Third local copy of this fixture (`orgAdmin` in `organizations.test.ts`,
 * `operatorIn` in `admin-settings.test.ts`); `test/helpers/actors.ts` is shared
 * across lanes, so consolidating waits for between rounds.
 */
async function memberOf(
  organizationId: string,
  capabilities: readonly string[],
  over: Record<string, unknown> = {},
) {
  const user = await account(over);
  const roleId = capabilities.length > 0 ? await role(capabilities) : null;
  await prisma.membership.create({ data: { userId: user.id, organizationId, roleId } });
  await invalidateUser(user.id);
  return { ...user, roleId };
}

/** The organisation's own administrator: bounded to their tenant, and nothing at root. */
const ORG_ADMIN = ["memberships:manage", "organizations:manage"];

/** A platform administrator: acting at root, which is what carries every organisation. */
async function platform() {
  const user = await account();
  await prisma.roleAssignment.create({
    data: {
      userId: user.id,
      roleId: await role(["organizations:manage", "memberships:manage"], 80),
    },
  });
  await invalidateUser(user.id);
  return user;
}

const headers = (cookie: string, organizationKey?: string) => ({
  cookie,
  ...(organizationKey ? { "x-organization": organizationKey } : {}),
});

/** The raw token, recovered from what `notify` was handed — it is nowhere else. */
function lastToken(): string {
  const call = notifyMock.notify.mock.calls.find((c) => c[0] === "organization.invitation_sent");
  const url = (call?.[1] as { acceptUrl: string }).acceptUrl;
  return url.slice(url.lastIndexOf("/") + 1);
}

async function invite(
  cookie: string,
  organizationId: string,
  email: string,
  roleId?: string,
  orgKey?: string,
) {
  return app.inject({
    method: "POST",
    url: `/admin/organizations/${organizationId}/invitations`,
    headers: headers(cookie, orgKey),
    payload: { email, ...(roleId ? { roleId } : {}) },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /me/organizations — the switcher list", () => {
  it("S1 200 — every key it returns is one `X-Organization` accepts, and it returns no others", async () => {
    // The endpoint's contract is "the values a client may send", so the test is
    // the round trip through the header rather than the shape of the payload.
    // A list that merely LOOKED right would pass a field-by-field assertion.
    const mine = await organization();
    const theirs = await organization();
    const actor = await memberOf(mine.id, ["orders:manage"]);

    const res = await app.inject({
      method: "GET",
      url: "/me/organizations",
      headers: headers(actor.cookie),
    });
    expect(res.statusCode).toBe(200);
    const keys = (res.json() as { organizations: { key: string }[] }).organizations.map(
      (o) => o.key,
    );

    const reachable = async (key: string) =>
      (await app.inject({ method: "GET", url: "/admin/me", headers: headers(actor.cookie, key) }))
        .statusCode;
    for (const key of keys) expect(await reachable(key)).toBe(200);
    // And the other half: an organisation NOT listed is refused. Without this
    // the loop above would pass against a list of everything.
    expect(keys).not.toContain(theirs.key);
    expect(await reachable(theirs.key)).toBe(403);
  });

  it("S2 401 — no cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/me/organizations" });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /me/organizations — F-590: what `status` says", () => {
  it("🔴 F-590: the contract says `status` is the effective one, as the route returns it", async () => {
    const org = await organization({ status: "SUSPENDED" });
    const member = await memberOf(org.id, ["orders:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/me/organizations",
      headers: { cookie: member.cookie },
    });
    // The declared status of the membership is ACTIVE; what the route returns
    // is what it means once the organisation's own status is applied.
    expect(
      (res.json() as { organizations: { id: string; status: string }[] }).organizations.find(
        (o) => o.id === org.id,
      )?.status,
    ).toBe("SUSPENDED");

    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, { operationId?: string; description?: string }>>;
    };
    const op = Object.values(spec.paths["/me/organizations"] ?? {}).find(
      (o) => o.operationId === "listMyOrganizations",
    );
    expect(op?.description).not.toMatch(/membership's own/);
    expect(op?.description).toMatch(/effective/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /me/organizations/invitations/{token}/accept — redeeming one", () => {
  it("S1 200 — the round-trip, and the response carries nothing token-shaped", async () => {
    const org = await organization();
    const admin = await platform();
    const invitee = await account();
    expect((await invite(admin.cookie, org.id, invitee.email!)).statusCode).toBe(201);
    const token = lastToken();

    const res = await app.inject({
      method: "POST",
      url: `/me/organizations/invitations/${token}/accept`,
      headers: headers(invitee.cookie),
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "membership",
      { userId: invitee.id, organizationId: org.id },
      { status: "ACTIVE" },
    );
    // The token left the system once, by email. Asserted against the whole body
    // rather than a named field, because a field that should not exist cannot
    // be named.
    expect(res.body).not.toContain(token);
  });

  it("S2 410 — the organisation was suspended between the invitation and the redemption", async () => {
    // The window nobody is watching: a valid, unexpired, unrevoked token for an
    // organisation that has since been switched off. `pickActingOrganization`
    // would refuse the membership anyway, so admitting them would mint a row
    // that grants nothing and reads as access.
    const org = await organization();
    const admin = await platform();
    const invitee = await account();
    await invite(admin.cookie, org.id, invitee.email!);
    const token = lastToken();
    await prisma.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });

    const res = await app.inject({
      method: "POST",
      url: `/me/organizations/invitations/${token}/accept`,
      headers: headers(invitee.cookie),
    });
    expect(res.statusCode).toBe(410);
    expect(
      await prisma.membership.count({ where: { userId: invitee.id, organizationId: org.id } }),
    ).toBe(0);
  });

  it("S3 401 — no session, and no membership is minted", async () => {
    const org = await organization();
    const admin = await platform();
    const invitee = await account();
    await invite(admin.cookie, org.id, invitee.email!);
    const token = lastToken();

    const res = await app.inject({
      method: "POST",
      url: `/me/organizations/invitations/${token}/accept`,
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.membership.count({ where: { organizationId: org.id } })).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/organizations/{id}/invitations — the invitation history", () => {
  it("S1 200 — the page envelope, and no row carries the token or its hash", async () => {
    // An invitation is a credential and this is the list of them, so the
    // credential class belongs here and not only on the create route. The hash
    // is not usable as a token, but it is the thing a dump would be searched
    // for, and `INVITATION_SELECT` is one line away from leaking it.
    const org = await organization();
    const admin = await platform();
    await invite(admin.cookie, org.id, `a-${unique()}@x.com`);
    const token = lastToken();
    const stored = await prisma.organizationInvitation.findFirstOrThrow({
      where: { organizationId: org.id },
      select: { tokenHash: true },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${org.id}/invitations?page=1&pageSize=20`,
      headers: headers(admin.cookie),
    });
    expect(res.statusCode).toBe(200);
    const payload = res.json() as { invitations: unknown[]; total: number };
    expect(payload.total).toBe(1);
    expect(res.body).not.toContain(token);
    expect(res.body).not.toContain(stored.tokenHash);
  });

  it("S2 400 — a page size beyond the declared maximum is refused, not clamped", async () => {
    const org = await organization();
    const admin = await platform();
    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${org.id}/invitations?page=1&pageSize=100000`,
      headers: headers(admin.cookie),
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 200 — it lists the organisation in the path and no other", async () => {
    const mine = await organization();
    const theirs = await organization();
    const admin = await platform();
    await invite(admin.cookie, theirs.id, `theirs-${unique()}@x.com`);
    await invite(admin.cookie, mine.id, `mine-${unique()}@x.com`);

    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${mine.id}/invitations?page=1&pageSize=20`,
      headers: headers(admin.cookie),
    });
    const payload = res.json() as { invitations: { email: string }[]; total: number };
    // `total` as well as the rows: the count is a second query, and a predicate
    // applied to one and not the other is how a list says "1 of 2".
    expect(payload.total).toBe(1);
    expect(payload.invitations[0]!.email).toContain("mine-");
  });

  it("S4 401 — no cookie", async () => {
    const org = await organization();
    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${org.id}/invitations`,
    });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/organizations/{id}/invitations — inviting somebody", () => {
  it("S1 201 — the round-trip, and what is stored is a hash of what was sent", async () => {
    const org = await organization();
    const admin = await platform();
    const email = `invitee-${unique()}@x.com`;

    const res = await invite(admin.cookie, org.id, email);
    expect(res.statusCode).toBe(201);
    const token = lastToken();
    const row = await prisma.organizationInvitation.findFirstOrThrow({
      where: { organizationId: org.id },
    });
    expect(row.email).toBe(email);
    expect(row.acceptedAt).toBeNull();
    // Not `!== token`: a hash of the WRONG thing would also differ from it.
    // The assertion is that this row's hash is the hash of this token, which is
    // what makes the stored value both unusable and correct.
    const { hashToken } = await import("../../../src/services/organization/invitation.service.js");
    expect(row.tokenHash).toBe(hashToken(token));
    expect(res.body).not.toContain(token);
  });

  it("S2 400 — an address that is not one, and nothing is written", async () => {
    const org = await organization();
    const admin = await platform();
    const res = await invite(admin.cookie, org.id, "not-an-address");
    expect(res.statusCode).toBe(400);
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      0,
    );
  });

  it("S3 404 — a `roleId` that is not a role, and nothing is written", async () => {
    const org = await organization();
    const admin = await platform();
    const res = await invite(admin.cookie, org.id, `x-${unique()}@x.com`, "role_does_not_exist");
    expect(res.statusCode).toBe(404);
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      0,
    );
  });

  it("🔴 F-300: an EXPIRED pending invitation does not block a new one", async () => {
    const org = await organization();
    const admin = await platform();
    const email = `again-${unique()}@x.com`;
    expect((await invite(admin.cookie, org.id, email)).statusCode).toBe(201);
    await prisma.organizationInvitation.updateMany({
      where: { organizationId: org.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const res = await invite(admin.cookie, org.id, email);
    expect(res.statusCode).toBe(201);
    const rows = await prisma.organizationInvitation.findMany({
      where: { organizationId: org.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    // The lapsed one is closed in the same transaction, so exactly one is live.
    expect(rows[0]!.revokedAt).not.toBeNull();
    expect(rows[1]!.revokedAt).toBeNull();

    // A LIVE one still blocks, which is what the index is for.
    expect((await invite(admin.cookie, org.id, email)).statusCode).toBe(409);
  });

  it("🔴 F-300: a database error that is not the unique index is not `invitation_already_pending`", async () => {
    const org = await organization();
    const { inviteToOrganization } =
      await import("../../../src/services/organization/invitation.service.js");
    // An inviter that does not exist is a foreign-key failure — a real
    // database error that has nothing to do with a pending invitation.
    const err = await inviteToOrganization({
      organizationId: org.id,
      email: `fk-${unique()}@x.com`,
      invitedBy: { id: "user_that_is_not_there", capabilities: new Set() },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { messageKey?: string }).messageKey).not.toBe(
      "organization.invitation_already_pending",
    );
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      0,
    );
  });

  it("S4 401 — no cookie, and nothing is written", async () => {
    const org = await organization();
    const res = await app.inject({
      method: "POST",
      url: `/admin/organizations/${org.id}/invitations`,
      payload: { email: `x-${unique()}@x.com` },
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      0,
    );
  });

  it("S5 403 — an invitation may not carry a role the inviter does not outrank (#978)", async () => {
    // An invitation is a role assignment with a delay on it: `acceptInvitation`
    // writes its `roleId` straight onto the membership. `assertRoleExists` was
    // `findUnique({ where: { id: roleId }, select: { id: true } })` — existence
    // and nothing else — so the invitation could carry ANY role on the
    // instance, and the invitee held it on arrival.
    //
    // The rank is checked at the MINT rather than at acceptance, because the
    // actor at acceptance is the invitee, and asking them to outrank the role
    // they are being given is not a question that means anything.
    //
    // The 403 baseline below is load-bearing in the positive case: without it,
    // "the invitee reaches the settings surface" would be true of an invitee
    // who could reach it anyway.
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    const elevated = await role(["settings:manage"], 90);
    const invitee = await account();

    const sent = await invite(orgAdmin.cookie, org.id, invitee.email!, elevated, org.key);
    expect(sent.statusCode).toBe(403);
    // No invitation exists. A refusal that mints the token and refuses the
    // RESPONSE has already handed out the credential.
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      0,
    );
  });

  it("S6 201 — and an ordinary role still goes out (#978)", async () => {
    // The other direction, without which a guard that refused every invitation
    // would satisfy S5. An organisation admin inviting into a role below them
    // is the whole point of the endpoint.
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    // Ranked below them, and carrying only what they hold (#249).
    const ordinary = await role(["memberships:manage"], 10);
    const invitee = await account();

    const sent = await invite(orgAdmin.cookie, org.id, invitee.email!, ordinary, org.key);
    expect(sent.statusCode).toBe(201);
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      1,
    );
  });

  it("S7 403 — nor a role below the inviter that carries a capability they lack (#249)", async () => {
    // The rank is not the whole question: a role ranked under the inviter can
    // still carry what the inviter does not hold, and the invitee would hold it.
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    const beyond = await role(["settings:manage"], 10);
    const invitee = await account();

    const sent = await invite(orgAdmin.cookie, org.id, invitee.email!, beyond, org.key);
    expect(sent.statusCode).toBe(403);
    expect(sent.json().error.key).toBe("role.cannot_grant_capability_you_lack");
    expect(await prisma.organizationInvitation.count({ where: { organizationId: org.id } })).toBe(
      0,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/organizations/{id}/invitations/{invitationId} — revoking one", () => {
  const revoke = (cookie: string, organizationId: string, invitationId: string) =>
    app.inject({
      method: "DELETE",
      url: `/admin/organizations/${organizationId}/invitations/${invitationId}`,
      headers: headers(cookie),
    });

  async function pending(cookie: string, organizationId: string) {
    await invite(cookie, organizationId, `x-${unique()}@x.com`);
    return prisma.organizationInvitation.findFirstOrThrow({ where: { organizationId } });
  }

  it("S1 200 — the round-trip, and the token stops working", async () => {
    const org = await organization();
    const admin = await platform();
    const invitee = await account();
    await invite(admin.cookie, org.id, invitee.email!);
    const token = lastToken();
    const row = await prisma.organizationInvitation.findFirstOrThrow({
      where: { organizationId: org.id },
    });

    expect((await revoke(admin.cookie, org.id, row.id)).statusCode).toBe(200);
    const stored = await prisma.organizationInvitation.findUniqueOrThrow({ where: { id: row.id } });
    expect(stored.revokedAt).not.toBeNull();
    // The row is the smaller half. What revoking has to mean is that the
    // credential is spent, and only the token can say that.
    const replay = await app.inject({
      method: "POST",
      url: `/me/organizations/invitations/${token}/accept`,
      headers: headers(invitee.cookie),
    });
    expect(replay.statusCode).toBe(410);
  });

  it("S2 200 — revoking twice is idempotent, and the second does not move the timestamp", async () => {
    const org = await organization();
    const admin = await platform();
    const row = await pending(admin.cookie, org.id);

    expect((await revoke(admin.cookie, org.id, row.id)).statusCode).toBe(200);
    const first = await prisma.organizationInvitation.findUniqueOrThrow({ where: { id: row.id } });
    expect((await revoke(admin.cookie, org.id, row.id)).statusCode).toBe(200);
    const second = await prisma.organizationInvitation.findUniqueOrThrow({ where: { id: row.id } });
    // An idempotent call that rewrote the timestamp would report the wrong
    // moment for when access was withdrawn, which is the one fact this row is
    // kept for.
    expect(second.revokedAt).toEqual(first.revokedAt);
  });

  it("S3 404 — another organisation's invitation, through the caller's OWN organisation", async () => {
    // The attempt `assertMayAdministerOrganization` cannot catch, because the
    // organisation in the path is genuinely theirs. Only the lookup composing
    // both ids refuses it, and the model declares this table `global_`, so the
    // scope scanner never checks that it does.
    const mine = await organization();
    const theirs = await organization();
    const admin = await platform();
    const orgAdmin = await memberOf(mine.id, ORG_ADMIN);
    const target = await pending(admin.cookie, theirs.id);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${mine.id}/invitations/${target.id}`,
      headers: headers(orgAdmin.cookie, mine.key),
    });
    expect(res.statusCode).toBe(404);
    const untouched = await prisma.organizationInvitation.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(untouched.revokedAt).toBeNull();
  });

  it("S4 401 — no cookie, and the invitation is untouched", async () => {
    const org = await organization();
    const admin = await platform();
    const row = await pending(admin.cookie, org.id);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/invitations/${row.id}`,
    });
    expect(res.statusCode).toBe(401);
    const untouched = await prisma.organizationInvitation.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(untouched.revokedAt).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/organizations/{id}/members — who is inside", () => {
  it("S1 200 — the page envelope, and only this organisation's members", async () => {
    const mine = await organization();
    const theirs = await organization();
    const admin = await platform();
    await memberOf(mine.id, ["orders:manage"]);
    const outsider = await memberOf(theirs.id, ["orders:manage"]);

    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${mine.id}/members?page=1&pageSize=20`,
      headers: headers(admin.cookie),
    });
    expect(res.statusCode).toBe(200);
    const payload = res.json() as { members: { userId: string }[]; total: number };
    expect(payload.total).toBe(1);
    expect(payload.members.map((m) => m.userId)).not.toContain(outsider.id);
  });

  it("S2 400 — a page size beyond the declared maximum is refused, not clamped", async () => {
    const org = await organization();
    const admin = await platform();
    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${org.id}/members?page=1&pageSize=100000`,
      headers: headers(admin.cookie),
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 401 — no cookie", async () => {
    const org = await organization();
    const res = await app.inject({ method: "GET", url: `/admin/organizations/${org.id}/members` });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/organizations/{id}/members/{userId} — changing one", () => {
  it("S1 200 — the round-trip, and suspending refuses the member's very next request", async () => {
    // The row is not the proof. A suspended membership has to stop resolving,
    // and the 200 before it is what makes the 403 after it mean the suspension
    // rather than a member who never had access.
    const org = await organization();
    const admin = await platform();
    await memberOf(org.id, ORG_ADMIN);
    const member = await memberOf(org.id, ["orders:manage"]);

    const acting = () =>
      app.inject({ method: "GET", url: "/admin/orders", headers: headers(member.cookie, org.key) });
    expect((await acting()).statusCode).toBe(200);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
      headers: headers(admin.cookie),
      payload: { status: "SUSPENDED" },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "membership",
      { userId: member.id, organizationId: org.id },
      { status: "SUSPENDED" },
    );
    expect((await acting()).statusCode).toBe(403);
  });

  it("S2 404 — a member of ANOTHER organisation, through the caller's own", async () => {
    const mine = await organization();
    const theirs = await organization();
    const orgAdmin = await memberOf(mine.id, ORG_ADMIN);
    const outsider = await memberOf(theirs.id, ["orders:manage"]);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${mine.id}/members/${outsider.id}`,
      headers: headers(orgAdmin.cookie, mine.key),
      payload: { status: "SUSPENDED" },
    });
    expect(res.statusCode).toBe(404);
    await expectPersisted(
      "membership",
      { userId: outsider.id, organizationId: theirs.id },
      { status: "ACTIVE" },
    );
  });

  it("S3 401 — no cookie, and the membership is unchanged", async () => {
    const org = await organization();
    const member = await memberOf(org.id, ["orders:manage"]);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
      payload: { status: "SUSPENDED" },
    });
    expect(res.statusCode).toBe(401);
    await expectPersisted(
      "membership",
      { userId: member.id, organizationId: org.id },
      { status: "ACTIVE" },
    );
  });

  it("S4 403 — an organisation admin may not give THEMSELVES a role that outranks them (#978)", async () => {
    // One request, and the actor chose both the role and the target — both
    // their own. `changeMemberRole` checked that the role existed and stopped
    // there, with `select: { id: true }`.
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    const elevated = await role(["memberships:manage", "settings:manage", "users:manage"], 90);

    const settings = () =>
      app.inject({
        method: "GET",
        url: "/admin/settings/",
        headers: headers(orgAdmin.cookie, org.key),
      });
    expect((await settings()).statusCode).toBe(403);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${orgAdmin.id}`,
      headers: headers(orgAdmin.cookie, org.key),
      payload: { roleId: elevated },
    });
    expect(res.statusCode).toBe(403);
    // The status is the smaller half: the surface they were reaching for is
    // still shut, and the membership still holds what it held.
    expect((await settings()).statusCode).toBe(403);
    const stored = await prisma.membership.findFirstOrThrow({
      where: { userId: orgAdmin.id, organizationId: org.id },
    });
    expect(stored.roleId).toBe(orgAdmin.roleId);
  });

  it("S5 403 — and the install tier cannot be reached this way either (#978)", async () => {
    // The capability `capability-resolver.ts` says in its own header cannot be
    // laundered: "`instance:manage` reaches a user only through a role that
    // explicitly grants it, so a second role can never launder a developer-tier
    // capability into someone's set." True of the resolver — and this endpoint
    // used to let the organisation admin choose WHICH role they held.
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    const install = await role(["memberships:manage", "instance:manage"], 99);

    const capabilities = async () => {
      const res = await app.inject({
        method: "GET",
        url: "/admin/me",
        headers: headers(orgAdmin.cookie, org.key),
      });
      return (res.json() as { capabilities: string[] }).capabilities;
    };
    expect(await capabilities()).not.toContain("instance:manage");

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${orgAdmin.id}`,
      headers: headers(orgAdmin.cookie, org.key),
      payload: { roleId: install },
    });
    expect(res.statusCode).toBe(403);
    expect(await capabilities()).not.toContain("instance:manage");
  });

  it("🔴 F-299: a refused role leaves the status and the end date unwritten too", async () => {
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    // Below the actor, so the status and the date are theirs to set and only
    // the role is refused.
    const member = await memberOf(org.id, []);
    const junior = await role(["orders:manage"], 10);
    await prisma.membership.update({
      where: { userId_organizationId: { userId: member.id, organizationId: org.id } },
      data: { roleId: junior },
    });
    member.roleId = junior;
    const elevated = await role(["memberships:manage", "settings:manage"], 90);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
      headers: headers(orgAdmin.cookie, org.key),
      payload: { status: "SUSPENDED", expiresAt: "2099-01-01T00:00:00.000Z", roleId: elevated },
    });
    expect(res.statusCode).toBe(403);
    const stored = await prisma.membership.findFirstOrThrow({
      where: { userId: member.id, organizationId: org.id },
    });
    expect(stored.status).toBe("ACTIVE");
    expect(stored.expiresAt).toBeNull();
    expect(stored.roleId).toBe(member.roleId);
    expect(await prisma.auditLog.count({ where: { targetId: org.id } })).toBe(0);
  });

  it("S6 200 — a role BELOW the actor is still assignable (#978)", async () => {
    // The control. An organisation admin administering their own organisation
    // is the case the guard must not break — and it nearly did: rank comes from
    // `RoleAssignment` rows, which a membership is not, so a naive guard ranks
    // every organisation admin at zero and refuses them everything.
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    const member = await memberOf(org.id, []);
    // Ranked below them, and carrying only what they hold (#249).
    const ordinary = await role(["memberships:manage"], 10);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
      headers: headers(orgAdmin.cookie, org.key),
      payload: { roleId: ordinary },
    });
    expect(res.statusCode).toBe(200);
    const stored = await prisma.membership.findFirstOrThrow({
      where: { userId: member.id, organizationId: org.id },
    });
    expect(stored.roleId).toBe(ordinary);
  });

  it("S10 403 — nor a role below the actor that carries a capability they lack (#249)", async () => {
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    const member = await memberOf(org.id, []);
    const beyond = await role(["settings:manage"], 10);
    const before = await prisma.membership.findFirstOrThrow({
      where: { userId: member.id, organizationId: org.id },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
      headers: headers(orgAdmin.cookie, org.key),
      payload: { roleId: beyond },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.key).toBe("role.cannot_grant_capability_you_lack");
    const stored = await prisma.membership.findFirstOrThrow({
      where: { userId: member.id, organizationId: org.id },
    });
    expect(stored.roleId).toBe(before.roleId);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/organizations/{id}/members/{userId} — removing one", () => {
  it("S1 200 — the round-trip, and access stops on the very next request", async () => {
    const org = await organization();
    const admin = await platform();
    await memberOf(org.id, ORG_ADMIN);
    const member = await memberOf(org.id, ["orders:manage"]);

    const acting = () =>
      app.inject({ method: "GET", url: "/admin/orders", headers: headers(member.cookie, org.key) });
    expect((await acting()).statusCode).toBe(200);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
      headers: headers(admin.cookie),
    });
    expect(res.statusCode).toBe(200);
    await expectGone("membership", { userId: member.id, organizationId: org.id });
    expect((await acting()).statusCode).toBe(403);
  });

  it("S2 404 — a member of ANOTHER organisation, through the caller's own", async () => {
    const mine = await organization();
    const theirs = await organization();
    const orgAdmin = await memberOf(mine.id, ORG_ADMIN);
    const outsider = await memberOf(theirs.id, ["orders:manage"]);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${mine.id}/members/${outsider.id}`,
      headers: headers(orgAdmin.cookie, mine.key),
    });
    expect(res.statusCode).toBe(404);
    await expectPersisted(
      "membership",
      { userId: outsider.id, organizationId: theirs.id },
      { status: "ACTIVE" },
    );
  });

  it("S3 401 — no cookie, and the membership survives", async () => {
    const org = await organization();
    const member = await memberOf(org.id, ["orders:manage"]);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/organizations/${org.id}/members/${member.id}`,
    });
    expect(res.statusCode).toBe(401);
    await expectPersisted(
      "membership",
      { userId: member.id, organizationId: org.id },
      { status: "ACTIVE" },
    );
  });
});

describe("GET /admin/organizations/{id}/assignable-roles — #349", () => {
  it("🔴 offers exactly the roles the invitation accepts from this manager of members", async () => {
    const org = await organization();
    const orgAdmin = await memberOf(org.id, ORG_ADMIN);
    await role(["memberships:manage"], 10);
    await role(["settings:manage"], 10);
    await role([], 90);

    const res = await app.inject({
      method: "GET",
      url: `/admin/organizations/${org.id}/assignable-roles?pageSize=100`,
      headers: headers(orgAdmin.cookie, org.key),
    });
    expect(res.statusCode, res.body).toBe(200);
    const offered = (res.json().roles as { id: string }[]).map((r) => r.id);
    expect(offered.length).toBeGreaterThan(0);
    for (const { id, key } of await prisma.role.findMany()) {
      const invitee = await account();
      const sent = await invite(orgAdmin.cookie, org.id, invitee.email!, id, org.key);
      expect(sent.statusCode, key).toBe(offered.includes(id) ? 201 : 403);
    }

    // Named in the reader's language as the roles screen names them, beside what is stored.
    const support = SYSTEM_ROLES.find((spec) => spec.key === "support")!;
    await prisma.role.create({
      data: { key: support.key, name: support.name, description: support.description, level: 10 },
    });
    const inPersian = await app.inject({
      method: "GET",
      url: `/admin/organizations/${org.id}/assignable-roles?pageSize=100`,
      headers: { ...headers(orgAdmin.cookie, org.key), "accept-language": "fa" },
    });
    const rows = inPersian.json().roles as Record<string, unknown>[];
    const seeded = rows.filter((row) => row.labelKey !== null);
    expect(seeded.length, "a system role is among them").toBeGreaterThan(0);
    for (const row of seeded) {
      expect(row.labelKey).toBe(`role.seed.${String(row.key)}.name`);
      expect(row.label).toMatch(/[\u0600-\u06FF]/);
      if (row.description !== null) expect(row.localizedDescription).toMatch(/[\u0600-\u06FF]/);
    }
    for (const row of rows.filter((each) => each.labelKey === null)) {
      expect([row.label, row.localizedDescription]).toEqual([row.name, row.description]);
    }

    const elsewhere = await organization();
    const refused = await app.inject({
      method: "GET",
      url: `/admin/organizations/${elsewhere.id}/assignable-roles`,
      headers: headers(orgAdmin.cookie, org.key),
    });
    expect([403, 404]).toContain(refused.statusCode);
  });
});
