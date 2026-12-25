import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The acting organisation, through the wire (M33 T33.4b).
 *
 * The rules themselves are unit-tested next door; what this file asserts is
 * that a real request goes through them — that the header is read, that the
 * capability set the permission gate sees is the one this context grants, and
 * that a suspension reaches a session established before it.
 *
 * Every case switches organisation on an ALREADY-ISSUED cookie. That is AC1's
 * "without a re-login" and it is also the property that would break first: the
 * cheap implementation resolves the context at login and puts it in the token,
 * where suspending a membership does nothing until the token expires.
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
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { capabilitiesForContext, pickActingOrganization } =
  await import("../../../src/services/organization/acting-organization.js");
const { resolveMemberships } =
  await import("../../../src/services/organization/membership.service.js");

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

/** A gated read: `content:manage` grants it, and nothing else does. */
const ENTRIES = "/admin/entries?page=1&pageSize=1";
/** A gated read behind a DIFFERENT capability, so the two contexts are told apart. */
/** The people of the acting organisation; the accounts behind them are the instance's (#222). */
const PEOPLE = "/admin/people?page=1&pageSize=1";

interface Me {
  capabilities: string[];
  organization: { id: string; key: string; name: string; isRoot: boolean };
}

const unique = () => Math.random().toString(36).slice(2, 10);

async function role(capabilities: string[], level = 30) {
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

/** An admin holding `capabilities` globally — i.e. inside the root organisation. */
async function admin(capabilities: string[]) {
  const user = await prisma.user.create({
    data: { email: `org-${unique()}@x.com`, role: "ADMIN" },
  });
  if (capabilities.length > 0) {
    await prisma.roleAssignment.create({
      data: { userId: user.id, roleId: await role(capabilities) },
    });
  }
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

async function organization(key: string, status: "ACTIVE" | "SUSPENDED" | "ARCHIVED" = "ACTIVE") {
  return prisma.organization.create({ data: { key, name: key, status } });
}

async function join(
  userId: string,
  organizationId: string,
  opts: { capabilities?: string[]; status?: "ACTIVE" | "INVITED" | "SUSPENDED" } = {},
) {
  return prisma.membership.create({
    data: {
      userId,
      organizationId,
      status: opts.status ?? "ACTIVE",
      roleId: opts.capabilities ? await role(opts.capabilities) : null,
    },
  });
}

/** One request, optionally acting as an organisation. */
const get = (url: string, cookie: string, organizationKey?: string) =>
  app.inject({
    method: "GET",
    url,
    headers: { cookie, ...(organizationKey ? { "x-organization": organizationKey } : {}) },
  });

const messageOf = (res: { json: () => unknown }) =>
  (res.json() as { error?: { message?: string } }).error?.message ?? "";

/** What a refused-organisation answer looks like, so AC5 can tell it from a permission refusal. */
const NOT_A_MEMBER = "Organization not found, or you are not an active member of it.";
const NO_PERMISSION = "You do not have permission to access this area.";

describe("acting-organisation resolution (M33 T33.4b)", () => {
  describe("switching context changes what you may do (AC1)", () => {
    it("carries A's capabilities in A and B's in B, on the same cookie", async () => {
      const actor = await admin([]);
      const [a, b] = [await organization("alpha"), await organization("beta")];
      await join(actor.id, a.id, { capabilities: ["content:manage"] });
      await join(actor.id, b.id, { capabilities: ["users:manage"] });

      // Editor in alpha: may list entries, may not list people.
      expect((await get(ENTRIES, actor.cookie, "alpha")).statusCode).toBe(200);
      expect((await get(PEOPLE, actor.cookie, "alpha")).statusCode).toBe(403);

      // People-admin in beta: exactly the other way round, with no re-login in
      // between — the same signed cookie was used for all four requests.
      expect((await get(PEOPLE, actor.cookie, "beta")).statusCode).toBe(200);
      expect((await get(ENTRIES, actor.cookie, "beta")).statusCode).toBe(403);
    });

    it("REPLACES rather than unions — a global capability does not follow you in", async () => {
      // The union implementation passes every test above and fails this one.
      // It is the whole security claim of the task: an editor at head office
      // must not edit a customer company's content because head office made
      // them an editor.
      const actor = await admin(["content:manage"]);
      const acme = await organization("acme");
      await join(actor.id, acme.id, { capabilities: ["users:manage"] });

      expect((await get(ENTRIES, actor.cookie)).statusCode).toBe(200);
      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(403);
    });

    it("a membership with no role there grants nothing there", async () => {
      const actor = await admin(["content:manage"]);
      const acme = await organization("acme");
      await join(actor.id, acme.id);

      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(403);
    });

    it("the install tier survives the switch, and it is the ONLY thing that does", async () => {
      // Asserted against `capabilitiesForContext` rather than through a route
      // because no endpoint is gated on `instance:*` today — the tier's power
      // is the visibility exemption and the guards, not a URL. Through the wire
      // is still what proves the losing half, which the second line does.
      const actor = await admin(["instance:manage", "content:manage"]);
      const acme = await organization("acme");
      await join(actor.id, acme.id, { capabilities: ["users:manage"] });

      const memberships = await resolveMemberships(actor.id);
      const acting = pickActingOrganization("acme", memberships);
      const held = await capabilitiesForContext(
        new Set(["instance:manage", "content:manage"] as const),
        acting,
      );

      // Kept, because losing it would strand the holder with no way to switch
      // back or repair anything — a lock-out, not a boundary.
      expect(held.has("instance:manage")).toBe(true);
      // Dropped, because head office making you an editor is not a reason to be
      // an editor inside a customer's company.
      expect(held.has("content:manage")).toBe(false);
      // And what the membership's own role grants is what is left.
      expect(held.has("users:manage")).toBe(true);
      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(403);
    });

    it("GET /admin/me reports the context it answered in, so the panel can show it", async () => {
      const actor = await admin(["content:manage"]);
      const acme = await organization("acme");
      await join(actor.id, acme.id, { capabilities: ["users:manage"] });

      const atRoot = (await get("/admin/me", actor.cookie)).json() as Me;
      expect(atRoot.organization).toMatchObject({ key: "root", isRoot: true });
      expect(atRoot.capabilities).toContain("content:manage");

      const atAcme = (await get("/admin/me", actor.cookie, "acme")).json() as Me;
      expect(atAcme.organization).toMatchObject({ key: "acme", isRoot: false });
      // The set and the context it applies to move together — a panel that
      // renders one without the other is showing an unverifiable claim.
      expect(atAcme.capabilities).toEqual(["users:manage"]);
    });

    it("GET /admin/me says the rank held here, a membership's role included (#222)", async () => {
      const actor = await admin(["content:manage"]);
      const acme = await organization("acme");
      await join(actor.id, acme.id, { capabilities: ["users:manage"] });
      const { role } = await prisma.membership.findFirstOrThrow({
        where: { userId: actor.id, organizationId: acme.id },
        include: { role: true },
      });
      await prisma.role.update({ where: { id: role!.id }, data: { level: 77 } });
      const level = async (key?: string) =>
        ((await get("/admin/me", actor.cookie, key)).json() as { level: number }).level;
      expect(await level()).toBeLessThan(77);
      expect(await level("acme")).toBe(77);
    });
  });

  describe("an organisation you may not act in (AC2)", () => {
    it("refuses an unknown key and a non-member one identically", async () => {
      const actor = await admin(["content:manage"]);
      await organization("secret-client");

      const unknown = await get(ENTRIES, actor.cookie, "no-such-organization");
      const notAMember = await get(ENTRIES, actor.cookie, "secret-client");

      expect(unknown.statusCode).toBe(403);
      expect(notAMember.statusCode).toBe(403);
      // Byte-identical, because the difference between them IS the fact worth
      // hiding: an account that can tell them apart can enumerate the tenants.
      expect(notAMember.body).toBe(unknown.body);
    });

    it("does not disclose the organisation's name anywhere in the answer", async () => {
      const actor = await admin(["content:manage"]);
      await prisma.organization.create({
        data: { key: "confidential-co", name: "Confidential Holdings BV" },
      });

      const res = await get(ENTRIES, actor.cookie, "confidential-co");
      expect(res.body).not.toContain("Confidential Holdings");
      expect(messageOf(res)).toBe(NOT_A_MEMBER);
    });
  });

  describe("no header — the documented default (AC3)", () => {
    it("MANY memberships: root, so an untouched client behaves exactly as before", async () => {
      const actor = await admin(["content:manage"]);
      await join(actor.id, (await organization("alpha")).id, { capabilities: [] });
      await join(actor.id, (await organization("beta")).id, { capabilities: [] });

      // Root keeps the global answer, so the header-less request is unchanged
      // by the existence of the two other memberships.
      expect((await get(ENTRIES, actor.cookie)).statusCode).toBe(200);
    });

    it("ONE membership: the root one every account gets, and it is enough", async () => {
      const actor = await admin(["content:manage"]);
      const memberships = await prisma.membership.findMany({ where: { userId: actor.id } });
      expect(memberships).toHaveLength(1);
      expect(memberships[0]?.organizationId).toBe(ROOT_ORGANIZATION_ID);

      expect((await get(ENTRIES, actor.cookie)).statusCode).toBe(200);
    });

    it("ZERO active memberships: refused, which is the deliberate lock-out", async () => {
      const actor = await admin(["content:manage"]);
      await prisma.membership.updateMany({
        where: { userId: actor.id },
        data: { status: "SUSPENDED" },
      });

      const res = await get(ENTRIES, actor.cookie);
      expect(res.statusCode).toBe(403);
      expect(messageOf(res)).toBe(NOT_A_MEMBER);
    });

    it("one NON-root membership left: it is chosen rather than refused", async () => {
      const actor = await admin([]);
      await prisma.membership.updateMany({
        where: { userId: actor.id },
        data: { status: "SUSPENDED" },
      });
      await join(actor.id, (await organization("alpha")).id, { capabilities: ["content:manage"] });

      expect((await get(ENTRIES, actor.cookie)).statusCode).toBe(200);
    });
  });

  describe("suspension reaches a live session (AC4)", () => {
    it("a membership suspended mid-session is refused on the very next request", async () => {
      const actor = await admin([]);
      const acme = await organization("acme");
      await join(actor.id, acme.id, { capabilities: ["content:manage"] });

      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(200);

      await prisma.membership.updateMany({
        where: { userId: actor.id, organizationId: acme.id },
        data: { status: "SUSPENDED" },
      });

      // Same cookie, no logout, no cache to bust: memberships are read per
      // request precisely so this needs nothing else to happen.
      const after = await get(ENTRIES, actor.cookie, "acme");
      expect(after.statusCode).toBe(403);
      expect(messageOf(after)).toBe(NOT_A_MEMBER);
    });

    it("suspending the ORGANISATION does the same, without touching a membership row", async () => {
      const actor = await admin([]);
      const acme = await organization("acme");
      await join(actor.id, acme.id, { capabilities: ["content:manage"] });
      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(200);

      await prisma.organization.update({ where: { id: acme.id }, data: { status: "SUSPENDED" } });

      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(403);
      // The membership was never rewritten, which is why reactivating restores
      // it — asserted next.
      const membership = await prisma.membership.findFirstOrThrow({
        where: { userId: actor.id, organizationId: acme.id },
      });
      expect(membership.status).toBe("ACTIVE");
    });

    it("reactivating the organisation restores access, again on the same session", async () => {
      const actor = await admin([]);
      const acme = await organization("acme", "SUSPENDED");
      await join(actor.id, acme.id, { capabilities: ["content:manage"] });
      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(403);

      await prisma.organization.update({ where: { id: acme.id }, data: { status: "ACTIVE" } });

      expect((await get(ENTRIES, actor.cookie, "acme")).statusCode).toBe(200);
    });

    it("suspending one organisation leaves the caller's other contexts alone", async () => {
      const actor = await admin([]);
      const [a, b] = [await organization("alpha"), await organization("beta")];
      await join(actor.id, a.id, { capabilities: ["content:manage"] });
      await join(actor.id, b.id, { capabilities: ["content:manage"] });

      await prisma.organization.update({ where: { id: a.id }, data: { status: "SUSPENDED" } });

      expect((await get(ENTRIES, actor.cookie, "alpha")).statusCode).toBe(403);
      expect((await get(ENTRIES, actor.cookie, "beta")).statusCode).toBe(200);
    });
  });

  describe("the order of the two checks (AC5)", () => {
    it("resolution runs BEFORE authorisation — the answer names the organisation", async () => {
      // This caller fails both checks: the organisation is not theirs AND they
      // hold no capability. Which message comes back is the observable proof of
      // which check ran first.
      const actor = await admin([]);
      await organization("acme");

      expect(messageOf(await get(ENTRIES, actor.cookie, "acme"))).toBe(NOT_A_MEMBER);
    });

    it("and AFTER authentication — no token means 401, whatever the header says", async () => {
      await organization("acme");
      const res = await app.inject({
        method: "GET",
        url: ENTRIES,
        headers: { "x-organization": "acme" },
      });
      // 401, not 403: an anonymous caller is never told anything about an
      // organisation, because authentication had already refused them.
      expect(res.statusCode).toBe(401);
    });

    it("a member who lacks the capability gets the PERMISSION refusal, not the other", async () => {
      // The mirror of the first case, and what stops it passing vacuously: once
      // resolution succeeds, the permission gate is what answers.
      const actor = await admin([]);
      await join(actor.id, (await organization("acme")).id, { capabilities: ["users:manage"] });

      expect(messageOf(await get(ENTRIES, actor.cookie, "acme"))).toBe(NO_PERMISSION);
    });
  });
});
