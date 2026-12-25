import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * `GET /admin/permissions/explain` — "why was I denied?" (#151, M34).
 *
 * The property that carries this endpoint is AGREEMENT. A diagnostic that
 * reaches its own verdict is worse than no diagnostic: the day it disagreed
 * with the gate, the explanation is the thing people would believe. So the
 * first test drives real requests through real routes and asserts the
 * explanation matches the status code, for every system role — which is the
 * one test a re-implementation cannot pass.
 *
 * Everything after it is about the REASON, which is the part that is genuinely
 * new: naming the first thing that refused, and the capability that would fix
 * it.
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
const { asAdmin, asBareAdmin, asOperatorIn, asUser, giveSystemRole } =
  await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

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

interface Explanation {
  subject: { id: string; displayName: string; avatarUrl: string | null; deleted: boolean };
  permission: string;
  declared: boolean;
  allowed: boolean;
  reason: string;
  reasonLabel: string;
  organization: { key: string; name: string; isRoot: boolean } | null;
  roles: { key: string; name: string; level: number; coversVia: string | null }[];
  coveredBy: string | null;
  missingCapabilities: string[];
}

async function explain(
  cookie: string,
  query: { permission: string; userId?: string; organization?: string },
) {
  const search = new URLSearchParams(query as Record<string, string>).toString();
  const res = await app.inject({
    method: "GET",
    url: `/admin/permissions/explain?${search}`,
    headers: { cookie },
  });
  return { res, body: res.json() as Explanation };
}

const unique = () => Math.random().toString(36).slice(2, 10);

/** An admin holding exactly one system role. */
async function adminWith(roleKey: string) {
  const actor = await asBareAdmin(app);
  await giveSystemRole(actor.id, roleKey);
  return actor;
}

describe("GET /admin/permissions/explain — the denial explainer (#151)", () => {
  /**
   * Real routes, with the permission each one declares. Read off the route
   * files rather than guessed — a pair whose permission drifted would make the
   * agreement test compare two unrelated things and still pass.
   */
  const MATRIX: readonly { url: string; permission: string; method?: "GET" | "PUT" }[] = [
    { url: "/admin/users?page=1&pageSize=1", permission: "users.list" },
    { url: "/admin/audit-logs?page=1&pageSize=1", permission: "audit.list" },
    { url: "/admin/coupons?page=1&pageSize=1", permission: "coupons.list" },
    { url: "/admin/media?page=1&pageSize=1", permission: "media.list" },
    { url: "/admin/orders?page=1&pageSize=1", permission: "orders.list" },
    { url: "/admin/permissions", permission: "roles.view" },
    // The pair that makes the comparison sharp. `orders:manage` grants READING
    // the workflow graph and not rewiring it, so this is the one row where "any
    // grant on this resource" and "this exact permission" disagree — and a
    // diagnostic that matched by resource prefix, the way the Quark precedent
    // did, would pass every other row. The body is deliberately invalid: an
    // allowed caller is refused by validation with a 400, never by writing.
    {
      url: "/admin/order-workflow/states",
      permission: "order_workflow.config",
      method: "PUT",
    },
  ];

  it("agrees with the real gate, for every system role and every route", async () => {
    const asker = await asAdmin(app, []); // super-admin: may ask about others
    const subjects = await Promise.all(
      ["editor", "fulfillment", "support", "super_admin"].map(async (key) => ({
        key,
        actor: await adminWith(key),
      })),
    );

    const disagreements: string[] = [];
    let denied = 0;
    let allowed = 0;
    for (const subject of subjects) {
      for (const entry of MATRIX) {
        const real = await app.inject({
          method: entry.method ?? "GET",
          url: entry.url,
          headers: { cookie: subject.actor.cookie },
          ...(entry.method === "PUT" ? { payload: {} } : {}),
        });
        const { body } = await explain(asker.cookie, {
          permission: entry.permission,
          userId: subject.actor.id,
        });
        const gateAllowed = real.statusCode !== 403;
        if (gateAllowed) allowed += 1;
        else denied += 1;
        if (gateAllowed !== body.allowed) {
          disagreements.push(
            `${subject.key} @ ${entry.url}: gate ${real.statusCode} vs explained ${String(body.allowed)} (${body.reason})`,
          );
        }
      }
    }

    expect(disagreements).toEqual([]);
    // Both halves have to occur, or the comparison above is vacuous.
    expect(allowed).toBeGreaterThan(0);
    expect(denied).toBeGreaterThan(0);
  });

  it("names the capability that would fix it, and the roles that were consulted", async () => {
    const asker = await asAdmin(app, []);
    const editor = await adminWith("editor");

    const { body } = await explain(asker.cookie, {
      permission: "orders.process",
      userId: editor.id,
    });

    expect(body.allowed).toBe(false);
    expect(body.reason).toBe("no_grant_covers");
    expect(body.missingCapabilities).toContain("orders:manage");
    // Not a suggestion to hand out everything: only capabilities that actually
    // carry this permission are named.
    expect(body.missingCapabilities).not.toContain("media:manage");
    expect(body.roles.map((r) => r.key)).toEqual(["editor"]);
    expect(body.roles[0]!.coversVia).toBeNull();
    expect(body.organization?.isRoot).toBe(true);
  });

  it("answers the allowed case too, and names the grant that covered it", async () => {
    const asker = await asAdmin(app, []);
    const fulfillment = await adminWith("fulfillment");

    const { body } = await explain(asker.cookie, {
      permission: "orders.process",
      userId: fulfillment.id,
    });

    expect(body.allowed).toBe(true);
    expect(body.reason).toBe("granted");
    expect(body.coveredBy).toBe("orders.process");
    expect(body.roles[0]!.coversVia).toBe("orders.process");
    expect(body.missingCapabilities).toEqual([]);
  });

  it("refuses a permission the catalog does not contain, rather than 500ing", async () => {
    const asker = await asAdmin(app, []);
    const { res, body } = await explain(asker.cookie, { permission: "orders.frobnicate" });

    expect(res.statusCode).toBe(200);
    expect(body.declared).toBe(false);
    expect(body.allowed).toBe(false);
    expect(body.reason).toBe("unknown_permission");
  });

  describe("GET /admin/permissions/explain — it names the FIRST thing that refused", () => {
    it("an account that is not an administrator", async () => {
      const asker = await asAdmin(app, []);
      const customer = await asUser(app);

      const { body } = await explain(asker.cookie, {
        permission: "orders.list",
        userId: customer.id,
      });
      expect(body.reason).toBe("no_admin_identity");
      // Not "no grants": a deactivated identity is a different screen to fix.
      expect(body.roles).toEqual([]);
    });

    it("a deactivated account, before any question about grants", async () => {
      const asker = await asAdmin(app, []);
      const suspended = await adminWith("super_admin");
      await prisma.user.update({ where: { id: suspended.id }, data: { status: "DISABLED" } });

      const { body } = await explain(asker.cookie, {
        permission: "orders.list",
        userId: suspended.id,
      });
      // A super-admin holds this permission; the account still cannot use it.
      expect(body.allowed).toBe(false);
      expect(body.reason).toBe("account_not_active");
    });

    it("an organisation they are not an active member of", async () => {
      const asker = await asAdmin(app, []);
      const subject = await adminWith("super_admin");

      const { body } = await explain(asker.cookie, {
        permission: "orders.list",
        userId: subject.id,
        organization: `nowhere-${unique()}`,
      });
      expect(body.reason).toBe("not_a_member");
    });

    it("held on the instance, and absent inside the organisation", async () => {
      const asker = await asAdmin(app, []);
      const subject = await adminWith("fulfillment"); // orders:manage globally

      const acme = await prisma.organization.create({
        data: { key: `acme-${unique()}`, name: "Acme" },
      });
      const narrow = await prisma.role.create({
        data: { key: `r-${unique()}`, name: "Narrow", level: 20 },
      });
      await prisma.roleCapability.create({
        data: { roleId: narrow.id, capability: "content:manage" },
      });
      await prisma.membership.create({
        data: { userId: subject.id, organizationId: acme.id, roleId: narrow.id },
      });
      await invalidateUser(subject.id);

      const inside = await explain(asker.cookie, {
        permission: "orders.list",
        userId: subject.id,
        organization: acme.key,
      });
      expect(inside.body.allowed).toBe(false);
      expect(inside.body.reason).toBe("capability_not_in_organization_role");
      expect(inside.body.roles.map((r) => r.key)).toEqual([narrow.key]);

      // The same question at the instance is a different answer, which is the
      // whole point of reporting the context.
      const outside = await explain(asker.cookie, {
        permission: "orders.list",
        userId: subject.id,
      });
      expect(outside.body.allowed).toBe(true);
    });

    it("a member with no back-office role there", async () => {
      const asker = await asAdmin(app, []);
      const subject = await adminWith("super_admin");
      const acme = await prisma.organization.create({
        data: { key: `acme-${unique()}`, name: "Acme" },
      });
      await prisma.membership.create({
        data: { userId: subject.id, organizationId: acme.id, roleId: null },
      });

      const { body } = await explain(asker.cookie, {
        permission: "orders.list",
        userId: subject.id,
        organization: acme.key,
      });
      expect(body.reason).toBe("no_roles_in_context");
      expect(body.roles).toEqual([]);
    });
  });

  it("tells a super-admin that the install tier is a different capability", async () => {
    const asker = await asAdmin(app, []);
    const superAdmin = await adminWith("super_admin");

    const { body } = await explain(asker.cookie, {
      permission: "instance.config",
      userId: superAdmin.id,
    });

    expect(body.allowed).toBe(false);
    expect(body.missingCapabilities).toEqual(["instance:manage"]);
  });

  describe("GET /admin/permissions/explain — who may ask", () => {
    it("lets an admin ask about themselves with no users.view", async () => {
      // `roles.view` comes from `users:manage`, which also carries `users.view`
      // — so the self case is proved by asking with the userId omitted, which
      // is the path that skips the second gate entirely.
      const asker = await asAdmin(app, []);
      const { res, body } = await explain(asker.cookie, { permission: "orders.list" });
      expect(res.statusCode).toBe(200);
      expect(body.subject.id).toBe(asker.id);
    });

    it("is closed to a guest, and to an admin who may not see roles", async () => {
      const guest = await app.inject({
        method: "GET",
        url: "/admin/permissions/explain?permission=orders.list",
      });
      expect(guest.statusCode).toBe(401);

      const editor = await adminWith("editor");
      const { res } = await explain(editor.cookie, { permission: "orders.list" });
      expect(res.statusCode).toBe(403);
    });

    it("404s on a subject that does not exist", async () => {
      const asker = await asAdmin(app, []);
      const { res } = await explain(asker.cookie, {
        permission: "orders.list",
        userId: "usr_does_not_exist",
      });
      expect(res.statusCode).toBe(404);
    });
  });

  it("names the subject with the closed actor shape and nothing else", async () => {
    const asker = await asAdmin(app, []);
    const subject = await asBareAdmin(app, { firstName: "Mina", lastName: "Karimi" });
    await giveSystemRole(subject.id, "support");

    const { res, body } = await explain(asker.cookie, {
      permission: "orders.list",
      userId: subject.id,
    });

    expect(res.statusCode).toBe(200);
    expect(Object.keys(body.subject).sort()).toEqual(["avatarUrl", "deleted", "displayName", "id"]);
    expect(body.subject.displayName).toBe("Mina Karimi");
    // An explanation must not disclose more than the 403 it explains.
    expect(res.body).not.toContain(subject.email);
  });

  describe("GET /admin/permissions/explain — another organisation (#1116)", () => {
    // The query named the organisation, and nothing asked whether the CALLER
    // may look there: an operator in A read B's name, who works for B, and
    // their role in it — and "is this id a member of that key" was one request.
    async function setting() {
      const tag = unique();
      const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
      const b = await prisma.organization.create({
        data: { key: `org-b-${tag}`, name: "B-CONFIDENTIAL-NAME" },
      });
      const role = await prisma.role.create({
        data: {
          key: `bsecret_${tag}`,
          name: "B finance lead",
          level: 50,
          capabilities: { create: [{ capability: "orders:manage" }] },
        },
      });
      const worker = await asBareAdmin(app);
      // Known to A as well: whoever is not is answered 404 whatever is asked (#222).
      await prisma.membership.createMany({
        data: [
          { userId: worker.id, organizationId: b.id, roleId: role.id },
          { userId: worker.id, organizationId: a.id },
        ],
      });
      await invalidateUser(worker.id);
      const caller = await asOperatorIn(app, a, ["users:manage"]);
      const ask = async (organization?: string) => {
        const res = await app.inject({
          method: "GET",
          url:
            `/admin/permissions/explain?permission=orders.view&userId=${worker.id}` +
            (organization === undefined ? "" : `&organization=${organization}`),
          headers: caller.headers,
        });
        expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
        return { raw: res.body, body: res.json() as Explanation };
      };
      return { a, b, worker, ask, caller };
    }

    it("🔴 answers B exactly as it answers an organisation that does not exist", async () => {
      const { b, ask } = await setting();
      const theirs = await ask(b.key);
      const nowhere = await ask(`no-such-org-${unique()}`);
      expect(theirs.body.reason).toBe("not_a_member");
      expect(theirs.raw).not.toContain("B-CONFIDENTIAL-NAME");
      expect(theirs.raw).not.toContain("B finance lead");
      const shape = (e: Explanation) => ({ ...e, subject: undefined });
      expect(shape(theirs.body)).toEqual(shape(nowhere.body));
    });

    it("🔴 answers for somebody unknown to the caller's organisation as for nobody at all", async () => {
      const { a, worker, caller } = await setting();
      const about = (userId: string) =>
        app.inject({
          url: `/admin/permissions/explain?permission=orders.view&userId=${userId}`,
          headers: caller.headers,
        });
      expect((await about(worker.id)).statusCode).toBe(200);
      await prisma.membership.deleteMany({ where: { userId: worker.id, organizationId: a.id } });
      const [stranger, nobody] = [await about(worker.id), await about("no-such-person")];
      expect(stranger.statusCode).toBe(404);
      expect(stranger.json()).toEqual(nobody.json());
    });

    it("an omitted organisation means the caller's own, not the instance", async () => {
      const { a, ask } = await setting();
      const own = await ask(a.key);
      const omitted = await ask();
      expect(omitted.body).toEqual(own.body);
    });

    it("the ROOT still explains anyone, anywhere — the tool's reason to exist", async () => {
      const { b, worker } = await setting();
      const root = await adminWith("super_admin");
      const { res, body } = await explain(root.cookie, {
        permission: "orders.view",
        userId: worker.id,
        organization: b.key,
      });
      expect(res.statusCode).toBe(200);
      expect([body.allowed, body.organization?.name]).toEqual([true, "B-CONFIDENTIAL-NAME"]);
    });
  });
});
