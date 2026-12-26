import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Organisations, memberships and invitations (M33 T33.4c).
 *
 * Two properties carry this surface, and both are asserted through the wire.
 *
 * An **invitation is a credential**, so it is tested the way a credential is:
 * not "does the happy path work" but "what happens when it is replayed, aimed
 * at somebody else, or used after it expired". AC1 is four separate refusals.
 *
 * **A cross-organisation attempt is written per endpoint**, because the
 * breakdown says that is where a missed scope check hides. The meta-test next
 * door proves the fourteenth endpoint will be checked too; this proves the
 * thirteen that exist.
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

/** Held so AC4 can assert what was raised, for whom, with what. */
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { hashToken, INVITATION_TTL_MS } =
  await import("../../../src/services/organization/invitation.service.js");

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

/** What an operator's own role ranks at, above the roles they administer. */
const OPERATOR_LEVEL = 50;

/**
 * `level` defaults to an ORDINARY role (#978).
 *
 * Every role in this file used to be minted at 30 — including the operators'
 * own — so no actor here outranked anything and the file could not exercise
 * the rank guard `setUserRoles` has run since T33.1d. The operators are now
 * minted at 50 and the roles they hand out at 10, which is the shape the rest
 * of the system already assumes; a test that wants the escalation asks for a
 * high level explicitly.
 */
async function role(capabilities: string[], level = 10) {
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

/** An admin whose GLOBAL role — i.e. inside root — grants `capabilities`. */
async function admin(capabilities: string[], email?: string) {
  const user = await prisma.user.create({
    data: { email: email ?? `adm-${unique()}@x.com`, role: "ADMIN" },
  });
  if (capabilities.length > 0) {
    await prisma.roleAssignment.create({
      data: { userId: user.id, roleId: await role(capabilities, OPERATOR_LEVEL) },
    });
  }
  await invalidateUser(user.id);
  return {
    id: user.id,
    email: user.email,
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
  };
}

/** A signed-in non-admin — the ordinary invitee. */
async function person(email?: string) {
  const user = await prisma.user.create({ data: { email: email ?? `p-${unique()}@x.com` } });
  return {
    id: user.id,
    email: user.email,
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
  };
}

async function organization(key: string) {
  return prisma.organization.create({ data: { key, name: `Org ${key}` } });
}

/** An admin who administers exactly one organisation, and nothing else. */
async function orgAdmin(organizationId: string) {
  const user = await admin([]);
  await prisma.membership.create({
    data: {
      userId: user.id,
      organizationId,
      roleId: await role(["memberships:manage", "organizations:manage"], OPERATOR_LEVEL),
    },
  });
  await invalidateUser(user.id);
  return user;
}

const PLATFORM = ["organizations:manage", "memberships:manage"];

interface Req {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  cookie: string;
  org?: string;
  body?: unknown;
}
const call = ({ method, url, cookie, org, body }: Req) =>
  app.inject({
    method,
    url,
    headers: { cookie, ...(org ? { "x-organization": org } : {}) },
    ...(body ? { payload: body } : {}),
  });

/** The raw token for an invitation, recovered from what `notify` was handed. */
function tokenFromNotify(): string {
  const call = notifyMock.notify.mock.calls.find((c) => c[0] === "organization.invitation_sent");
  const url = (call?.[1] as { acceptUrl: string }).acceptUrl;
  return url.slice(url.lastIndexOf("/") + 1);
}

async function invite(
  actorCookie: string,
  organizationId: string,
  email: string,
  roleId?: string,
  org?: string,
) {
  return call({
    method: "POST",
    url: `/admin/organizations/${organizationId}/invitations`,
    cookie: actorCookie,
    org,
    body: { email, ...(roleId ? { roleId } : {}) },
  });
}

const accept = (token: string, cookie: string) =>
  app.inject({
    method: "POST",
    url: `/me/organizations/invitations/${token}/accept`,
    headers: { cookie },
  });

describe("POST /admin/organizations/{id}/invitations — organisations and memberships (M33 T33.4c)", () => {
  describe("an invitation is a credential (AC1)", () => {
    it("is emailed, never returned — the response carries no token", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");

      const res = await invite(actor.cookie, acme.id, "new@x.com");
      expect(res.statusCode).toBe(201);
      // A token in a response body is a live credential in an access log, a
      // browser history and a screenshot.
      expect(res.body).not.toContain(tokenFromNotify());
      expect(res.json()).toMatchObject({ invitation: { email: "new@x.com", status: "PENDING" } });
    });

    it("is stored as a hash, so a database dump contains nothing usable", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      await invite(actor.cookie, acme.id, "new@x.com");
      const token = tokenFromNotify();

      const row = await prisma.organizationInvitation.findFirstOrThrow();
      expect(row.tokenHash).not.toBe(token);
      expect(row.tokenHash).toBe(hashToken(token));
    });

    it("is single-use — replaying it after acceptance fails", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const invitee = await person("invitee@x.com");
      await invite(actor.cookie, acme.id, invitee.email!);
      const token = tokenFromNotify();

      expect((await accept(token, invitee.cookie)).statusCode).toBe(200);
      const replay = await accept(token, invitee.cookie);
      expect(replay.statusCode).toBe(410);
      // …and it did not mint a second membership.
      expect(
        await prisma.membership.count({ where: { userId: invitee.id, organizationId: acme.id } }),
      ).toBe(1);
    });

    it("is bound to the ADDRESS — somebody else's token is not yours", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      await invite(actor.cookie, acme.id, "intended@x.com");
      const token = tokenFromNotify();

      const interloper = await person("someone-else@x.com");
      const res = await accept(token, interloper.cookie);
      // 404, not 403: a caller must not learn that a token is real by watching
      // the status change.
      expect(res.statusCode).toBe(404);
      expect(await prisma.membership.count({ where: { userId: interloper.id } })).toBe(1); // root only
    });

    it("is bound to the ORGANISATION — accepting joins that one and no other", async () => {
      const actor = await admin(PLATFORM);
      const [acme, other] = [await organization("acme"), await organization("other")];
      const invitee = await person("invitee@x.com");
      await invite(actor.cookie, acme.id, invitee.email!);

      await accept(tokenFromNotify(), invitee.cookie);
      const memberships = await prisma.membership.findMany({ where: { userId: invitee.id } });
      expect(memberships.map((m) => m.organizationId).sort()).toEqual(
        [ROOT_ORGANIZATION_ID, acme.id].sort(),
      );
      expect(memberships.some((m) => m.organizationId === other.id)).toBe(false);
    });

    it("expires", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const invitee = await person("invitee@x.com");
      await invite(actor.cookie, acme.id, invitee.email!);
      const token = tokenFromNotify();

      await prisma.organizationInvitation.updateMany({
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      expect((await accept(token, invitee.cookie)).statusCode).toBe(410);
      expect(
        await prisma.membership.count({ where: { userId: invitee.id, organizationId: acme.id } }),
      ).toBe(0);
    });

    it("expires within the declared window, not whenever", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      await invite(actor.cookie, acme.id, "new@x.com");
      const row = await prisma.organizationInvitation.findFirstOrThrow();
      const ttl = row.expiresAt.getTime() - row.createdAt.getTime();
      expect(Math.abs(ttl - INVITATION_TTL_MS)).toBeLessThan(5_000);
    });

    it("a revoked invitation cannot be redeemed", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const invitee = await person("invitee@x.com");
      await invite(actor.cookie, acme.id, invitee.email!);
      const token = tokenFromNotify();
      const invitationId = (await prisma.organizationInvitation.findFirstOrThrow()).id;

      const revoked = await call({
        method: "DELETE",
        url: `/admin/organizations/${acme.id}/invitations/${invitationId}`,
        cookie: actor.cookie,
      });
      expect(revoked.statusCode).toBe(200);
      expect((await accept(token, invitee.cookie)).statusCode).toBe(410);
    });

    it("allows only one pending invitation per address, so live tokens cannot pile up", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      expect((await invite(actor.cookie, acme.id, "new@x.com")).statusCode).toBe(201);
      expect((await invite(actor.cookie, acme.id, "new@x.com")).statusCode).toBe(409);

      // Revoking releases the address — the index is partial for exactly this.
      const invitationId = (await prisma.organizationInvitation.findFirstOrThrow()).id;
      await call({
        method: "DELETE",
        url: `/admin/organizations/${acme.id}/invitations/${invitationId}`,
        cookie: actor.cookie,
      });
      expect((await invite(actor.cookie, acme.id, "new@x.com")).statusCode).toBe(201);
    });

    it("refuses to invite somebody who is already inside", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person("member@x.com");
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });

      expect((await invite(actor.cookie, acme.id, member.email!)).statusCode).toBe(409);
    });

    it("an unknown token is a 404 that says nothing", async () => {
      const invitee = await person();
      expect((await accept("not-a-real-token-value-here", invitee.cookie)).statusCode).toBe(404);
    });
  });

  describe("an invitee with no account yet (AC3)", () => {
    it("is invitable, and joins once an account for that address exists", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      // What it carries is the operator's to give (#249).
      const editor = await role(["memberships:manage"]);

      // Nobody holds this address at invite time — the whole point of AC3.
      expect(await prisma.user.findUnique({ where: { email: "newcomer@x.com" } })).toBeNull();
      expect((await invite(actor.cookie, acme.id, "newcomer@x.com", editor)).statusCode).toBe(201);
      const token = tokenFromNotify();

      // The documented flow: they sign in with the invited address, which is
      // what creates the account (OTP does this today), and then redeem.
      const newcomer = await person("newcomer@x.com");
      const res = await accept(token, newcomer.cookie);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ organizationKey: "acme" });
      // The role the invitation named is the role they hold there.
      const membership = await prisma.membership.findFirstOrThrow({
        where: { userId: newcomer.id, organizationId: acme.id },
      });
      expect(membership.roleId).toBe(editor);
      expect(membership.status).toBe("ACTIVE");
    });

    it("matches the address case-insensitively", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      await invite(actor.cookie, acme.id, "Mixed.Case@X.com");
      const token = tokenFromNotify();

      const invitee = await person("mixed.case@x.com");
      expect((await accept(token, invitee.cookie)).statusCode).toBe(200);
    });

    it("acceptance is not an admin act — an ordinary account may redeem", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const invitee = await person("plain@x.com");
      await invite(actor.cookie, acme.id, invitee.email!);

      const user = await prisma.user.findUniqueOrThrow({ where: { id: invitee.id } });
      expect(user.role).toBe("CUSTOMER");
      expect((await accept(tokenFromNotify(), invitee.cookie)).statusCode).toBe(200);
    });

    it("requires a session — an anonymous caller cannot redeem", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      await invite(actor.cookie, acme.id, "new@x.com");

      const res = await app.inject({
        method: "POST",
        url: `/me/organizations/invitations/${tokenFromNotify()}/accept`,
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("an organisation admin stays inside their own (AC2)", () => {
    /** The thirteen endpoints, each attempted against an organisation that is not theirs. */
    const crossOrgAttempts: [Req["method"], string, string][] = [
      ["GET", "", "view"],
      ["PATCH", "", "edit"],
      ["DELETE", "", "delete"],
      ["GET", "/members", "list members"],
      ["GET", "/invitations", "list invitations"],
      ["POST", "/invitations", "invite"],
    ];
    it.each(crossOrgAttempts)("refuses %s /organizations/:id%s (%s)", async (method, suffix) => {
      const mine = await organization("mine");
      const theirs = await organization("theirs");
      const actor = await orgAdmin(mine.id);

      const res = await call({
        method,
        url: `/admin/organizations/${theirs.id}${suffix}`,
        cookie: actor.cookie,
        org: "mine",
        body: method === "PATCH" ? { name: "Renamed" } : undefined,
        ...(method === "POST" ? { body: { email: "x@x.com" } } : {}),
      });
      // 404, not 403: a caller must not learn another organisation exists by
      // watching the status code change.
      expect(res.statusCode).toBe(404);
    });

    it("refuses the member endpoints against another organisation", async () => {
      const mine = await organization("mine");
      const theirs = await organization("theirs");
      const actor = await orgAdmin(mine.id);
      const victim = await person();
      await prisma.membership.create({
        data: { userId: victim.id, organizationId: theirs.id },
      });

      const patched = await call({
        method: "PATCH",
        url: `/admin/organizations/${theirs.id}/members/${victim.id}`,
        cookie: actor.cookie,
        org: "mine",
        body: { status: "SUSPENDED" },
      });
      const removed = await call({
        method: "DELETE",
        url: `/admin/organizations/${theirs.id}/members/${victim.id}`,
        cookie: actor.cookie,
        org: "mine",
      });

      expect([patched.statusCode, removed.statusCode]).toEqual([404, 404]);
      const untouched = await prisma.membership.findFirstOrThrow({
        where: { userId: victim.id, organizationId: theirs.id },
      });
      expect(untouched.status).toBe("ACTIVE");
    });

    it("refuses revoking another organisation's invitation", async () => {
      const platform = await admin(PLATFORM);
      const mine = await organization("mine");
      const theirs = await organization("theirs");
      await invite(platform.cookie, theirs.id, "target@x.com");
      const invitationId = (await prisma.organizationInvitation.findFirstOrThrow()).id;

      const actor = await orgAdmin(mine.id);
      const res = await call({
        method: "DELETE",
        url: `/admin/organizations/${theirs.id}/invitations/${invitationId}`,
        cookie: actor.cookie,
        org: "mine",
      });
      expect(res.statusCode).toBe(404);
      expect(
        (await prisma.organizationInvitation.findUniqueOrThrow({ where: { id: invitationId } }))
          .revokedAt,
      ).toBeNull();
    });

    it("but DOES manage its own — the refusals above are not a blanket ban", async () => {
      const mine = await organization("mine");
      const actor = await orgAdmin(mine.id);

      const viewed = await call({
        method: "GET",
        url: `/admin/organizations/${mine.id}`,
        cookie: actor.cookie,
        org: "mine",
      });
      // The header matters: without it the request acts at ROOT, where an
      // organisation admin holds nothing — which is T33.4b working, not a bug.
      const invited = await invite(actor.cookie, mine.id, "colleague@x.com", undefined, "mine");
      const members = await call({
        method: "GET",
        url: `/admin/organizations/${mine.id}/members`,
        cookie: actor.cookie,
        org: "mine",
      });

      expect([viewed.statusCode, invited.statusCode, members.statusCode]).toEqual([200, 201, 200]);
    });

    it("fails CLOSED when the header is forgotten — no header means root, where they hold nothing", async () => {
      // The failure mode worth having: an organisation admin who omits
      // `X-Organization` acts at root, holds nothing there, and is refused. The
      // opposite default — carrying their organisation's rights wherever they
      // go — is the union semantics T33.4b spent a task refusing.
      const mine = await organization("mine");
      const actor = await orgAdmin(mine.id);

      const withHeader = await call({
        method: "GET",
        url: `/admin/organizations/${mine.id}/members`,
        cookie: actor.cookie,
        org: "mine",
      });
      const without = await call({
        method: "GET",
        url: `/admin/organizations/${mine.id}/members`,
        cookie: actor.cookie,
      });

      expect(withHeader.statusCode).toBe(200);
      expect(without.statusCode).toBe(403);
    });

    it("cannot enumerate the tenant list, nor create a company", async () => {
      const mine = await organization("mine");
      await organization("secret-client");
      const actor = await orgAdmin(mine.id);

      const listed = await call({
        method: "GET",
        url: "/admin/organizations?page=1&pageSize=50",
        cookie: actor.cookie,
        org: "mine",
      });
      const created = await call({
        method: "POST",
        url: "/admin/organizations",
        cookie: actor.cookie,
        org: "mine",
        body: { key: "brand-new", name: "Brand New" },
      });

      expect(listed.statusCode).toBe(403);
      expect(created.statusCode).toBe(403);
      expect(listed.body).not.toContain("secret-client");
    });

    it("a platform admin at root reaches every organisation", async () => {
      const actor = await admin(PLATFORM);
      const theirs = await organization("theirs");

      expect(
        (
          await call({
            method: "GET",
            url: `/admin/organizations/${theirs.id}`,
            cookie: actor.cookie,
          })
        ).statusCode,
      ).toBe(200);
    });
  });

  describe("every lifecycle event notifies the right person (AC4)", () => {
    const raised = (key: string) =>
      notifyMock.notify.mock.calls
        .filter((c) => c[0] === key)
        .map((c) => ({
          context: c[1] as Record<string, unknown>,
          options: c[2] as { user?: string },
        }));

    it("invitation sent → the invitee, with the link and the expiry", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      await invite(actor.cookie, acme.id, "invitee@x.com");

      const [sent] = raised("organization.invitation_sent");
      expect(sent?.options.user).toBe("invitee@x.com");
      expect(sent?.context).toMatchObject({ organizationName: "Org acme" });
      expect(String(sent?.context.acceptUrl)).toContain("/organizations/invitations/");
    });

    it("invitation accepted → the person who sent it, not the ops inbox", async () => {
      const actor = await admin(PLATFORM, "inviter@x.com");
      const acme = await organization("acme");
      const invitee = await person("invitee@x.com");
      await invite(actor.cookie, acme.id, invitee.email!);
      await accept(tokenFromNotify(), invitee.cookie);

      const [accepted] = raised("organization.invitation_accepted");
      expect(accepted?.options.user).toBe("inviter@x.com");
      expect(accepted?.context).toMatchObject({ email: "invitee@x.com" });
    });

    it("role changed → the member whose role changed", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person("member@x.com");
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });
      // What it carries is the operator's to give (#249).
      const editor = await role(["memberships:manage"]);

      await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
        body: { roleId: editor },
      });

      const [changed] = raised("organization.role_changed");
      expect(changed?.options.user).toBe("member@x.com");
    });

    it("membership suspended → the member, and only on suspension", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person("member@x.com");
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });

      const url = `/admin/organizations/${acme.id}/members/${member.id}`;
      await call({ method: "PATCH", url, cookie: actor.cookie, body: { status: "SUSPENDED" } });
      expect(raised("organization.membership_suspended")[0]?.options.user).toBe("member@x.com");

      // Reactivating is not a suspension, and must not send the suspension mail.
      notifyMock.notify.mockClear();
      await call({ method: "PATCH", url, cookie: actor.cookie, body: { status: "ACTIVE" } });
      expect(raised("organization.membership_suspended")).toEqual([]);
    });

    it("membership removed → the person removed", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person("member@x.com");
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });

      await call({
        method: "DELETE",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
      });

      const [removed] = raised("organization.membership_removed");
      expect(removed?.options.user).toBe("member@x.com");
      expect(removed?.context).toMatchObject({ organizationName: "Org acme" });
    });
  });

  describe("an organisation cannot be left unadministerable (AC5)", () => {
    async function organizationWithTwoAdmins() {
      const acme = await organization("acme");
      const adminRole = await role(["memberships:manage"]);
      const [a, b] = [await person("a@x.com"), await person("b@x.com")];
      for (const p of [a, b]) {
        await prisma.user.update({ where: { id: p.id }, data: { role: "ADMIN" } });
        await prisma.membership.create({
          data: { userId: p.id, organizationId: acme.id, roleId: adminRole },
        });
      }
      return { acme, a, b };
    }

    it("refuses removing the last administrator", async () => {
      const actor = await admin(PLATFORM);
      const { acme, a, b } = await organizationWithTwoAdmins();
      const url = (id: string) => `/admin/organizations/${acme.id}/members/${id}`;

      // The first goes: one is left.
      expect(
        (await call({ method: "DELETE", url: url(a.id), cookie: actor.cookie })).statusCode,
      ).toBe(200);
      // The second does not.
      const last = await call({ method: "DELETE", url: url(b.id), cookie: actor.cookie });
      expect(last.statusCode).toBe(409);
      expect(
        await prisma.membership.count({ where: { userId: b.id, organizationId: acme.id } }),
      ).toBe(1);
    });

    it("refuses suspending the last administrator", async () => {
      const actor = await admin(PLATFORM);
      const { acme, a, b } = await organizationWithTwoAdmins();
      await call({
        method: "DELETE",
        url: `/admin/organizations/${acme.id}/members/${a.id}`,
        cookie: actor.cookie,
      });

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${b.id}`,
        cookie: actor.cookie,
        body: { status: "SUSPENDED" },
      });
      expect(res.statusCode).toBe(409);
    });

    it("refuses DEMOTING the last administrator — the same lock-out, a different verb", async () => {
      const actor = await admin(PLATFORM);
      const { acme, a, b } = await organizationWithTwoAdmins();
      await call({
        method: "DELETE",
        url: `/admin/organizations/${acme.id}/members/${a.id}`,
        cookie: actor.cookie,
      });

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${b.id}`,
        cookie: actor.cookie,
        body: { roleId: null },
      });
      expect(res.statusCode).toBe(409);
    });

    it("does not block an organisation that never had one", async () => {
      // Refusing here would make a fresh organisation impossible to populate.
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });

      const res = await call({
        method: "DELETE",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
      });
      expect(res.statusCode).toBe(200);
    });
  });

  describe("a membership is an assignment, and is ranked (#978)", () => {
    /**
     * `PATCH …/members/:userId { roleId }` is the only assignment path that did
     * not run `assertOutranks`, so an organisation admin could name the install
     * tier and be it. Two halves, and the second is why the first is not enough
     * on its own: an org admin's power comes from a MEMBERSHIP role, which the
     * global rank reckoning cannot see — so the guard has to ask for the rank
     * inside this organisation or it refuses the people it exists to serve.
     */
    it("refuses granting a role that outranks the actor — the install tier included", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });
      const installTier = await role(["instance:manage"], 100);

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
        body: { roleId: installTier },
      });

      expect(res.statusCode).toBe(403);
      const row = await prisma.membership.findFirstOrThrow({
        where: { userId: member.id, organizationId: acme.id },
      });
      expect(row.roleId).toBeNull();
    });

    it("refuses an actor granting a role to THEMSELVES that outranks them", async () => {
      // The shape the issue reports: one request, and the caller is the target.
      const acme = await organization("acme");
      const actor = await orgAdmin(acme.id);
      const above = await role(["instance:manage"], 100);

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${actor.id}`,
        cookie: actor.cookie,
        org: "acme",
        body: { roleId: above },
      });

      expect(res.statusCode).toBe(403);
      const row = await prisma.membership.findFirstOrThrow({
        where: { userId: actor.id, organizationId: acme.id },
      });
      expect(row.roleId).not.toBe(above);
    });

    it("refuses STRIPPING a role that outranks the actor — the quiet direction", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const powerful = await person();
      await prisma.membership.create({
        data: {
          userId: powerful.id,
          organizationId: acme.id,
          roleId: await role(["memberships:manage"], 90),
        },
      });

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${powerful.id}`,
        cookie: actor.cookie,
        body: { roleId: null },
      });

      expect(res.statusCode).toBe(403);
      const row = await prisma.membership.findFirstOrThrow({
        where: { userId: powerful.id, organizationId: acme.id },
      });
      expect(row.roleId).not.toBeNull();
    });

    it("an organisation admin can still administer their own organisation", async () => {
      // 🔴 The half that makes the guard usable. An org admin holds NO global
      // role assignment, so `resolveActorAuthority` ranks them at zero and a
      // naive guard refuses them every act inside the company they run. The
      // rank has to be read for THIS organisation.
      const acme = await organization("acme");
      const actor = await orgAdmin(acme.id);
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });
      // A role ranked below them, carrying only what they hold (#249).
      const ordinary = await role(["memberships:manage"]);

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
        org: "acme",
        body: { roleId: ordinary },
      });

      expect(res.statusCode).toBe(200);
      const row = await prisma.membership.findFirstOrThrow({
        where: { userId: member.id, organizationId: acme.id },
      });
      expect(row.roleId).toBe(ordinary);
    });

    it("and that rank does not follow them into another organisation", async () => {
      // The widening is scoped, or it is an escalation of its own: a level-50
      // membership in acme must not let its holder act on a level-40 role in
      // beta, where they hold nothing.
      const acme = await organization("acme");
      const beta = await organization("beta");
      const actor = await orgAdmin(acme.id);
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: beta.id } });
      const ordinary = await role(["content:manage"], 40);

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${beta.id}/members/${member.id}`,
        cookie: actor.cookie,
        org: "acme",
        body: { roleId: ordinary },
      });

      // 404 rather than 403, on the AC2 precedent above: a caller must not
      // learn another organisation exists by watching the status code. What
      // matters here is the row — the rank earned in acme bought nothing.
      expect(res.statusCode).toBe(404);
      const row = await prisma.membership.findFirstOrThrow({
        where: { userId: member.id, organizationId: beta.id },
      });
      expect(row.roleId).toBeNull();
    });

    it("refuses INVITING somebody into a role that outranks the actor (#978)", async () => {
      // 🔴 Found by the role-lookup registry, not by the issue. An invitation is
      // a role assignment with a delay on it: whatever `roleId` it carries is
      // written straight onto the membership when the token is redeemed. So an
      // organisation admin could invite an address they control, naming the
      // install tier, and hold it one click later — the same escalation as the
      // one above, through a door nobody was watching, and slower.
      const acme = await organization("acme");
      const actor = await orgAdmin(acme.id);
      const installTier = await role(["instance:manage"], 100);

      const res = await invite(actor.cookie, acme.id, "newcomer@x.com", installTier, "acme");

      expect(res.statusCode).toBe(403);
      // The invitation must not exist. A refusal that mints the token and
      // refuses the response has already handed out the credential.
      expect(
        await prisma.organizationInvitation.count({ where: { email: "newcomer@x.com" } }),
      ).toBe(0);
    });

    it("allows inviting into a role the actor outranks and whose capabilities they hold (#978, #249)", async () => {
      const acme = await organization("acme");
      const actor = await orgAdmin(acme.id);
      const ordinary = await role(["memberships:manage"]);

      const res = await invite(actor.cookie, acme.id, "newcomer@x.com", ordinary, "acme");
      expect(res.statusCode).toBe(201);
    });

    it("🔴 refuses giving a member a role below the actor that carries a capability they lack (F-026, #249)", async () => {
      // The rank alone let it through: the role is ranked under the actor, and
      // carries what the actor does not hold. That is escalation by proxy.
      const acme = await organization("acme");
      const actor = await orgAdmin(acme.id);
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });
      const beyond = await role(["orders:manage"]);

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
        org: "acme",
        body: { roleId: beyond },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error.key).toBe("role.cannot_grant_capability_you_lack");
      const row = await prisma.membership.findFirstOrThrow({
        where: { userId: member.id, organizationId: acme.id },
      });
      expect(row.roleId).toBeNull();
    });

    it("🔴 refuses inviting into a role below the actor that carries a capability they lack (F-026, #249)", async () => {
      const acme = await organization("acme");
      const actor = await orgAdmin(acme.id);
      const beyond = await role(["orders:manage@all_orgs"]);

      const res = await invite(actor.cookie, acme.id, "newcomer@x.com", beyond, "acme");

      expect(res.statusCode).toBe(403);
      expect(res.json().error.key).toBe("role.cannot_grant_capability_you_lack");
      expect(
        await prisma.organizationInvitation.count({ where: { email: "newcomer@x.com" } }),
      ).toBe(0);
    });

    /**
     * An operator whose GLOBAL role carries `orders:manage` and whose
     * membership role in `acme` does not, and the role carrying it.
     */
    async function globalOnly() {
      const acme = await organization("acme");
      const actor = await admin(["orders:manage", ...PLATFORM]);
      await prisma.membership.create({
        data: {
          userId: actor.id,
          organizationId: acme.id,
          roleId: await role(["memberships:manage"], OPERATOR_LEVEL),
        },
      });
      await invalidateUser(actor.id);
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });
      return { acme, actor, member, orders: await role(["orders:manage"]) };
    }

    it("🔴 #302: acting here, what they hold globally is not theirs to hand out here", async () => {
      const { acme, actor, member, orders } = await globalOnly();
      const url = `/admin/organizations/${acme.id}/members/${member.id}`;
      const give = (org?: string) =>
        call({ method: "PATCH", url, cookie: actor.cookie, org, body: { roleId: orders } });

      const refused = await give("acme");
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().error.key).toBe("role.cannot_grant_capability_you_lack");
      const invited = await invite(actor.cookie, acme.id, "newcomer@x.com", orders, "acme");
      expect(invited.statusCode, invited.body).toBe(403);
      expect(await prisma.organizationInvitation.count()).toBe(0);

      // Acting for the instance they do hold it, and may.
      expect((await give()).statusCode).toBe(200);
      expect((await invite(actor.cookie, acme.id, "newcomer@x.com", orders)).statusCode).toBe(201);
    });

    it("🔴 #302: acting for the instance, what only their membership role carries is not theirs either", async () => {
      const acme = await organization("acme");
      const actor = await admin(PLATFORM);
      const orders = ["memberships:manage", "orders:manage"];
      await prisma.membership.create({
        data: {
          userId: actor.id,
          organizationId: acme.id,
          roleId: await role(orders, OPERATOR_LEVEL),
        },
      });
      await invalidateUser(actor.id);
      const beyond = await role(["orders:manage"]);

      const atRoot = await invite(actor.cookie, acme.id, "newcomer@x.com", beyond);
      expect(atRoot.statusCode, atRoot.body).toBe(403);
      const here = await invite(actor.cookie, acme.id, "newcomer@x.com", beyond, "acme");
      expect(here.statusCode, here.body).toBe(201);
    });

    it("answers 404 for a role that does not exist, before it answers 403", async () => {
      const actor = await admin(PLATFORM);
      const acme = await organization("acme");
      const member = await person();
      await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });

      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}/members/${member.id}`,
        cookie: actor.cookie,
        body: { roleId: "role_does_not_exist" },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("the root organisation keeps the instance reachable", () => {
    it("cannot be deleted, re-keyed or suspended through the API", async () => {
      const actor = await admin(PLATFORM);
      const url = `/admin/organizations/${ROOT_ORGANIZATION_ID}`;

      expect((await call({ method: "DELETE", url, cookie: actor.cookie })).statusCode).toBe(409);
      expect(
        (await call({ method: "PATCH", url, cookie: actor.cookie, body: { key: "not-root" } }))
          .statusCode,
      ).toBe(409);
      expect(
        (await call({ method: "PATCH", url, cookie: actor.cookie, body: { status: "SUSPENDED" } }))
          .statusCode,
      ).toBe(409);
    });

    it("is renameable, because an instance renaming itself is ordinary", async () => {
      const actor = await admin(PLATFORM);
      const res = await call({
        method: "PATCH",
        url: `/admin/organizations/${ROOT_ORGANIZATION_ID}`,
        cookie: actor.cookie,
        body: { name: "Head Office" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ organization: { name: "Head Office", isRoot: true } });
    });

    it("refuses removing somebody from it — a trigger would put them back anyway", async () => {
      const actor = await admin(PLATFORM);
      const member = await person();
      const res = await call({
        method: "DELETE",
        url: `/admin/organizations/${ROOT_ORGANIZATION_ID}/members/${member.id}`,
        cookie: actor.cookie,
      });
      expect(res.statusCode).toBe(409);
    });

    it("never mints a second root, whatever the create body says", async () => {
      const actor = await admin(PLATFORM);
      const res = await call({
        method: "POST",
        url: "/admin/organizations",
        cookie: actor.cookie,
        body: { key: "pretender", name: "Pretender", isRoot: true },
      });
      // `additionalProperties: false` refuses the field outright, which is the
      // strongest form of "never settable".
      expect(res.statusCode).toBe(400);
      expect(await prisma.organization.count({ where: { isRoot: true } })).toBe(1);
    });
  });

  describe("the switcher list (GET /me/organizations)", () => {
    it("lists what the caller may send in X-Organization, root included", async () => {
      const actor = await admin([]);
      const acme = await organization("acme");
      await prisma.membership.create({ data: { userId: actor.id, organizationId: acme.id } });

      const res = await app.inject({
        method: "GET",
        url: "/me/organizations",
        headers: { cookie: actor.cookie },
      });
      const body = res.json() as { organizations: { key: string; isRoot: boolean }[] };
      expect(body.organizations.map((o) => o.key)).toEqual(["root", "acme"]);
      expect(body.organizations[0]?.isRoot).toBe(true);
    });

    it("reports the EFFECTIVE status, so a client never offers a refused context", async () => {
      const actor = await admin([]);
      const acme = await prisma.organization.create({
        data: { key: "acme", name: "Acme", status: "SUSPENDED" },
      });
      await prisma.membership.create({
        data: { userId: actor.id, organizationId: acme.id, status: "ACTIVE" },
      });

      const body = (
        await app.inject({
          method: "GET",
          url: "/me/organizations",
          headers: { cookie: actor.cookie },
        })
      ).json() as { organizations: { key: string; status: string }[] };
      expect(body.organizations.find((o) => o.key === "acme")?.status).toBe("SUSPENDED");
    });

    it("requires a session", async () => {
      expect((await app.inject({ method: "GET", url: "/me/organizations" })).statusCode).toBe(401);
    });
  });
});

describe("🔴 #5: ranks on members, live administrators, old invitations, keys (F-028–F-032)", () => {
  const member = (orgId: string, userId: string) =>
    `/admin/organizations/${orgId}/members/${userId}`;

  it("F-028: a lower operator cannot suspend, date or remove a member whose role outranks theirs", async () => {
    const acme = await organization("acme");
    const actor = await orgAdmin(acme.id); // its role is at OPERATOR_LEVEL
    const senior = await person();
    await prisma.membership.create({
      data: {
        userId: senior.id,
        organizationId: acme.id,
        roleId: await role(["memberships:manage"], OPERATOR_LEVEL + 10),
      },
    });

    for (const body of [{ status: "SUSPENDED" }, { expiresAt: "2099-01-01T00:00:00.000Z" }]) {
      const res = await call({
        method: "PATCH",
        url: member(acme.id, senior.id),
        cookie: actor.cookie,
        org: "acme",
        body,
      });
      expect(res.statusCode, JSON.stringify(body)).toBe(403);
    }
    const removed = await call({
      method: "DELETE",
      url: member(acme.id, senior.id),
      cookie: actor.cookie,
      org: "acme",
    });
    expect(removed.statusCode).toBe(403);
    const row = await prisma.membership.findFirstOrThrow({
      where: { userId: senior.id, organizationId: acme.id },
    });
    expect(row).toMatchObject({ status: "ACTIVE", expiresAt: null });
  });

  it("F-028: a time-boxed member cannot push out their own end date", async () => {
    const acme = await organization("acme");
    const actor = await orgAdmin(acme.id);
    const tomorrow = new Date(Date.now() + 86_400_000);
    await prisma.membership.updateMany({
      where: { userId: actor.id, organizationId: acme.id },
      data: { expiresAt: tomorrow },
    });

    const res = await call({
      method: "PATCH",
      url: member(acme.id, actor.id),
      cookie: actor.cookie,
      org: "acme",
      body: { expiresAt: "2099-01-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(403);
    const row = await prisma.membership.findFirstOrThrow({
      where: { userId: actor.id, organizationId: acme.id },
    });
    expect(row.expiresAt).toEqual(tomorrow);
  });

  it("F-028: in root, a member's instance roles count, so the developer is not suspended out of it", async () => {
    const actor = await admin(PLATFORM); // level OPERATOR_LEVEL, acting in root
    const developer = await admin([]);
    await prisma.roleAssignment.create({
      data: { userId: developer.id, roleId: await role(["instance:manage"], 100) },
    });
    await invalidateUser(developer.id);

    const res = await call({
      method: "PATCH",
      url: member(ROOT_ORGANIZATION_ID, developer.id),
      cookie: actor.cookie,
      body: { status: "SUSPENDED" },
    });
    expect(res.statusCode).toBe(403);
    expect(
      (
        await prisma.membership.findFirstOrThrow({
          where: { userId: developer.id, organizationId: ROOT_ORGANIZATION_ID },
        })
      ).status,
    ).toBe("ACTIVE");
  });

  it("F-029: an administrator whose membership has lapsed does not count as the one left", async () => {
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const adminRole = await role(["memberships:manage"]);
    const [live, lapsed] = [await person(), await person()];
    for (const [p, expiresAt] of [
      [live, null],
      [lapsed, new Date(Date.now() - 60_000)],
    ] as const) {
      await prisma.user.update({ where: { id: p.id }, data: { role: "ADMIN" } });
      await prisma.membership.create({
        data: { userId: p.id, organizationId: acme.id, roleId: adminRole, expiresAt },
      });
    }

    const res = await call({
      method: "DELETE",
      url: member(acme.id, live.id),
      cookie: actor.cookie,
    });
    expect(res.statusCode).toBe(409);
  });

  /** Two administrators of `acme`, one per entry of `expiresAt`. */
  async function administrators(acmeId: string, dates: readonly (Date | null)[]) {
    const adminRole = await role(["memberships:manage"]);
    const people = [];
    for (const expiresAt of dates) {
      const p = await person();
      await prisma.user.update({ where: { id: p.id }, data: { role: "ADMIN" } });
      await prisma.membership.create({
        data: { userId: p.id, organizationId: acmeId, roleId: adminRole, expiresAt },
      });
      people.push(p);
    }
    return people as [(typeof people)[number], (typeof people)[number]];
  }
  const friday = () => new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);

  it("🔴 #250: an administrator whose membership ends on Friday does not count as the one left", async () => {
    // Counting them called the change safe, and the organisation ran out of
    // administrators by the clock. Only an undated membership counts, as the
    // instance's own floor counts only an undated grant (#150).
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const [undated] = await administrators(acme.id, [null, friday()]);

    const res = await call({
      method: "DELETE",
      url: member(acme.id, undated.id),
      cookie: actor.cookie,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("organization.would_leave_no_administrator");
    expect(
      await prisma.membership.count({ where: { userId: undated.id, organizationId: acme.id } }),
    ).toBe(1);
  });

  it("🔴 #250: nor may the last undated administrator be dated while another's date is set", async () => {
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const [undated] = await administrators(acme.id, [null, friday()]);

    const res = await call({
      method: "PATCH",
      url: member(acme.id, undated.id),
      cookie: actor.cookie,
      body: { expiresAt: friday().toISOString() },
    });
    expect(res.statusCode).toBe(409);
    const row = await prisma.membership.findFirstOrThrow({
      where: { userId: undated.id, organizationId: acme.id },
    });
    expect(row.expiresAt).toBeNull();
  });

  it("#250: with two undated administrators, one may still be removed", async () => {
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const [first] = await administrators(acme.id, [null, null]);

    const res = await call({
      method: "DELETE",
      url: member(acme.id, first.id),
      cookie: actor.cookie,
    });
    expect(res.statusCode).toBe(200);
  });

  it("🔴 #250: two requests that each date one of the last two administrators cannot both pass", async () => {
    // The check and the write are one step under the organisation's own lock:
    // each request counted the other as staying, and both wrote.
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const [a, b] = await administrators(acme.id, [null, null]);

    const results = await Promise.all(
      [a, b].map((p) =>
        call({
          method: "PATCH",
          url: member(acme.id, p.id),
          cookie: actor.cookie,
          body: { expiresAt: friday().toISOString() },
        }),
      ),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(
      await prisma.membership.count({
        where: { organizationId: acme.id, userId: { in: [a.id, b.id] }, expiresAt: null },
      }),
    ).toBe(1);
  });

  it("🔴 #250: a removal waits for the organisation's administrator lock before it counts", async () => {
    // A rendezvous rather than a race: the test holds the lock the PATCH takes,
    // and the DELETE must still be waiting when the test lets go. A removal that
    // counted without it would have answered already.
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const [first] = await administrators(acme.id, [null, null]);

    let answered = false;
    let removal: Promise<{ statusCode: number }> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"organization:administrators:" + acme.id}))`;
      removal = call({ method: "DELETE", url: member(acme.id, first.id), cookie: actor.cookie });
      void removal.then(() => {
        answered = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(answered).toBe(false);
    });
    expect((await removal!).statusCode).toBe(200);
  });

  it("F-030: an old invitation does not undo a suspension, nor change the role", async () => {
    const acme = await organization("acme");
    const kept = await role([]);
    const offered = await role(["memberships:manage"]);
    const invitee = await person();
    await prisma.membership.create({
      data: { userId: invitee.id, organizationId: acme.id, roleId: kept, status: "SUSPENDED" },
    });
    const token = `invitation-token-${unique()}`;
    await prisma.organizationInvitation.create({
      data: {
        organizationId: acme.id,
        email: invitee.email!,
        roleId: offered,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
    });

    const res = await accept(token, invitee.cookie);
    expect(res.statusCode).toBe(410);
    expect(res.json().error.key).toBe("organization.invitation_membership_suspended");
    const row = await prisma.membership.findFirstOrThrow({
      where: { userId: invitee.id, organizationId: acme.id },
    });
    expect(row).toMatchObject({ status: "SUSPENDED", roleId: kept });
    // Refused, so not spent: an administrator who lifts the suspension can let it be used.
    expect(
      (await prisma.organizationInvitation.findFirstOrThrow({ where: { organizationId: acme.id } }))
        .acceptedAt,
    ).toBeNull();
  });

  it("F-030: an old invitation does not change an active member's role", async () => {
    const acme = await organization("acme");
    const kept = await role([]);
    const offered = await role(["memberships:manage"]);
    const invitee = await person();
    await prisma.membership.create({
      data: { userId: invitee.id, organizationId: acme.id, roleId: kept, status: "ACTIVE" },
    });
    const token = `invitation-token-${unique()}`;
    await prisma.organizationInvitation.create({
      data: {
        organizationId: acme.id,
        email: invitee.email!,
        roleId: offered,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
    });

    const res = await accept(token, invitee.cookie);
    expect(res.statusCode).toBeLessThan(300);
    const row = await prisma.membership.findFirstOrThrow({
      where: { userId: invitee.id, organizationId: acme.id },
    });
    expect(row).toMatchObject({ status: "ACTIVE", roleId: kept });
  });

  it("F-030: accepting completes an INVITED membership, keeping its role", async () => {
    const acme = await organization("acme");
    const kept = await role([]);
    const offered = await role(["memberships:manage"]);
    const invitee = await person();
    await prisma.membership.create({
      data: { userId: invitee.id, organizationId: acme.id, roleId: kept, status: "INVITED" },
    });
    const token = `invitation-token-${unique()}`;
    await prisma.organizationInvitation.create({
      data: {
        organizationId: acme.id,
        email: invitee.email!,
        roleId: offered,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
    });

    const res = await accept(token, invitee.cookie);
    expect(res.statusCode).toBeLessThan(300);
    const row = await prisma.membership.findFirstOrThrow({
      where: { userId: invitee.id, organizationId: acme.id },
    });
    expect(row).toMatchObject({ status: "ACTIVE", roleId: kept });
  });

  it("F-031: a retired key is refused and leaves no organisation behind", async () => {
    const actor = await admin(PLATFORM);
    const created = await call({
      method: "POST",
      url: "/admin/organizations",
      cookie: actor.cookie,
      body: { key: "old-key", name: "Old" },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().organization.id;
    expect(
      (
        await call({
          method: "PATCH",
          url: `/admin/organizations/${id}`,
          cookie: actor.cookie,
          body: { key: "new-key" },
        })
      ).statusCode,
    ).toBe(200);

    const again = await call({
      method: "POST",
      url: "/admin/organizations",
      cookie: actor.cookie,
      body: { key: "old-key", name: "Usurper" },
    });
    expect(again.statusCode).toBe(409);
    expect(await prisma.organization.count({ where: { name: "Usurper" } })).toBe(0);
  });

  it("F-032: an organisation's own administrator renames it, and may not re-key or suspend it", async () => {
    const acme = await organization("acme");
    const actor = await orgAdmin(acme.id);
    const patch = (body: Record<string, unknown>) =>
      call({
        method: "PATCH",
        url: `/admin/organizations/${acme.id}`,
        cookie: actor.cookie,
        org: "acme",
        body,
      });

    expect((await patch({ key: "elsewhere" })).statusCode).toBe(403);
    expect((await patch({ status: "SUSPENDED" })).statusCode).toBe(403);
    expect((await patch({ name: "Acme Ltd" })).statusCode).toBe(200);
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: acme.id } })).toMatchObject({
      key: "acme",
      status: "ACTIVE",
      name: "Acme Ltd",
    });
  });
});

describe("🔴 F-039: who runs a company, and who is in it, is in the audit log", () => {
  const rows = () =>
    prisma.auditLog.findMany({
      where: { action: { startsWith: "organization." } },
      orderBy: { createdAt: "asc" },
      select: { action: true, actorId: true, targetId: true, organizationId: true, metadata: true },
    });

  it("POST, PATCH and DELETE /admin/organizations each leave a row, the last in the instance's log", async () => {
    const actor = await admin(PLATFORM);
    const made = await call({
      method: "POST",
      url: "/admin/organizations",
      cookie: actor.cookie,
      body: { key: "acme", name: "Acme" },
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().organization.id as string;
    const url = `/admin/organizations/${id}`;
    const changed = await call({
      method: "PATCH",
      url,
      cookie: actor.cookie,
      body: { status: "SUSPENDED" },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const gone = await call({ method: "DELETE", url, cookie: actor.cookie });
    expect(gone.statusCode, gone.body).toBe(200);

    const written = await rows();
    expect(written.map((row) => [row.action, row.actorId, row.targetId])).toEqual([
      ["organization.create", actor.id, id],
      ["organization.update", actor.id, id],
      ["organization.delete", actor.id, id],
    ]);
    expect(written[1]!.metadata).toEqual({ fields: ["status"], status: "SUSPENDED" });
    expect(written[2]).toMatchObject({
      organizationId: ROOT_ORGANIZATION_ID,
      metadata: { key: "acme" },
    });
  });

  it("a refused act leaves none", async () => {
    const actor = await admin(PLATFORM);
    const res = await call({
      method: "DELETE",
      url: `/admin/organizations/${ROOT_ORGANIZATION_ID}`,
      cookie: actor.cookie,
    });
    expect(res.statusCode).toBe(409);
    expect(await rows()).toEqual([]);
  });

  it("a member's role, status and removal, and an invitation's whole life, are in the company's log", async () => {
    const actor = await admin(PLATFORM);
    const acme = await organization("acme");
    const member = await person();
    const roleId = await role([]);
    await prisma.membership.create({ data: { userId: member.id, organizationId: acme.id } });
    const url = `/admin/organizations/${acme.id}/members/${member.id}`;
    const patch = (body: unknown) => call({ method: "PATCH", url, cookie: actor.cookie, body });
    expect((await patch({ roleId })).statusCode).toBe(200);
    expect((await patch({ status: "SUSPENDED" })).statusCode).toBe(200);
    expect((await call({ method: "DELETE", url, cookie: actor.cookie })).statusCode).toBe(200);

    const invitee = await person();
    const sent = await invite(actor.cookie, acme.id, invitee.email!, roleId);
    const invitationId = sent.json().invitation.id as string;
    expect((await accept(tokenFromNotify(), invitee.cookie)).statusCode).toBe(200);
    const second = await invite(actor.cookie, acme.id, "other@x.com");
    const revoked = await call({
      method: "DELETE",
      url: `/admin/organizations/${acme.id}/invitations/${second.json().invitation.id}`,
      cookie: actor.cookie,
    });
    expect(revoked.statusCode).toBe(200);

    const written = await rows();
    expect(written.every((row) => row.organizationId === acme.id && row.targetId === acme.id)).toBe(
      true,
    );
    expect(written.map((row) => [row.action, row.actorId])).toEqual([
      ["organization.member_role_change", actor.id],
      ["organization.member_status_change", actor.id],
      ["organization.member_remove", actor.id],
      ["organization.invitation_create", actor.id],
      ["organization.invitation_accept", invitee.id],
      ["organization.invitation_create", actor.id],
      ["organization.invitation_revoke", actor.id],
    ]);
    expect(written[0]!.metadata).toEqual({ userId: member.id, before: null, after: roleId });
    expect(written[1]!.metadata).toEqual({ userId: member.id, status: "SUSPENDED" });
    expect(written[3]!.metadata).toEqual({ invitationId, roleId });
    // The log keeps ids and facts, never the address an invitation went to.
    expect(JSON.stringify(written)).not.toContain("@");
  });
});
