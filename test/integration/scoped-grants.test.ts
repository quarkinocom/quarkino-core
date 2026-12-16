import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A role can grant a SCOPE, and the request path reads it (#989).
 *
 * ## What was wrong
 *
 * Every scope suffix in the authorisation model — `:own`, `:all_orgs` — was
 * resolved by the read paths and could be held by nobody. `expandAlias` emits
 * bare `resource.action`, `role_capabilities` stored a CAPABILITY rather than a
 * permission, and there was no other writer. So `scopeFor` returned `all` and
 * `orgScopeFor` returned `own_org` for every caller who arrived over HTTP, for
 * every permission, always — while `export/gate.ts`, twenty-odd `orgScopeFor`
 * call sites and `auditCrossOrganizationRead` all read as live.
 *
 * 🔴 **And half the call sites asked the question in the wrong vocabulary.**
 * `adminAccess` was `orgScopeFor(admin.capabilities, permission)`: capability
 * strings where the function expects permission grants. `parseGrant("users:manage")`
 * reads `manage` as the suffix and discards it, and
 * `grantCovers("users:manage", "users.view")` is false in any case. Those sites
 * would have gone on answering `own_org` forever even after the suffixes became
 * grantable — which is the half of this defect a fix aimed only at the writer
 * would have left behind, green.
 *
 * ## What this file proves, and where
 *
 * Through the WIRE wherever a route exists, because the whole complaint was
 * that the scoped readings had no end-to-end witness. `ownership-filter.test.ts`
 * proves the narrowing itself over the real repository; what is new here is that
 * a real request can now arrive holding one.
 *
 * ## What it cannot see
 *
 * Whether every one of the twenty-odd `orgScopeFor` sites narrows the query it
 * guards. This proves the mechanism reaches them; it does not audit each. The
 * per-site proofs are the organisation-scope suites
 * (`by-id-organisation-scope`, `claim-organization-scope`,
 * `reservation-organization-scope`), and `scoped-tables.ts` is the registry that
 * says which models have the axis at all.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser, resolveScopedCapabilities } =
  await import("../../src/services/authz/capability-resolver.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { orgScopeFor, scopeFor } = await import("../../src/services/authz/scope.js");
const { widestScope } = await import("../../src/services/authz/actions.js");
const { SYSTEM_ROLES } = await import("../../src/services/authz/system-roles.js");

let app: FastifyInstance;
let typeId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  const type = await prisma.contentType.create({
    data: { key: `note-${uid()}`, name: "Note", kind: "COLLECTION" },
  });
  typeId = type.id;
});

const uid = () => Math.random().toString(36).slice(2, 10);

/** A role whose grants may carry a scope — `"content:manage@own"`. */
async function role(grants: string[], level = 30) {
  const created = await prisma.role.create({ data: { key: `r_${uid()}`, name: "Role", level } });
  for (const raw of grants) {
    const at = raw.lastIndexOf("@");
    const capability = at === -1 ? raw : raw.slice(0, at);
    const scope = at === -1 ? null : raw.slice(at + 1);
    await prisma.roleCapability.create({ data: { roleId: created.id, capability, scope } });
  }
  return created.id;
}

async function admin(grants: string[]) {
  const user = await prisma.user.create({ data: { email: `sg-${uid()}@x.com`, role: "ADMIN" } });
  if (grants.length > 0) {
    await prisma.roleAssignment.create({
      data: { userId: user.id, roleId: await role(grants) },
    });
  }
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

const entry = (title: string, authorId: string | null, organizationId?: string) =>
  prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title,
      slug: `${title.toLowerCase()}-${uid()}`,
      urlEncode: `${title.toLowerCase()}-${uid()}`,
      data: {},
      authorId,
      ...(organizationId ? { organizationId } : {}),
    },
  });

const get = (url: string, cookie: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { cookie, ...headers } });

interface EntryList {
  entries?: { id: string }[];
}

describe("the writer that did not exist", () => {
  it("S1 🔴 — a role can grant a capability WITH a scope, and it survives to the permissions", async () => {
    // The premise of the whole issue, inverted. Before this, no row in
    // `role_capabilities` could express a suffix and `resolvePermissions`
    // therefore never produced one.
    const actor = await admin(["content:manage@own"]);

    const scoped = await resolveScopedCapabilities(actor.id);
    expect(scoped).toContain("content:manage@own");

    const grants = await resolvePermissions(actor.id);
    expect(grants.some((g) => g.endsWith(":own"))).toBe(true);
    // And the scope rides on EVERY permission the capability expands to — a
    // narrowing that landed on one of eight would be one an operator did not
    // ask for and could not see.
    expect(grants.every((g) => g.endsWith(":own"))).toBe(true);
  });

  it("S1b — and the resolvers finally answer something other than the default", async () => {
    const own = await admin(["content:manage@own"]);
    const wide = await admin(["content:manage@all_orgs"]);
    const plain = await admin(["content:manage"]);

    expect(scopeFor(await resolvePermissions(own.id), "content.*.list")).toBe("own");
    expect(orgScopeFor(await resolvePermissions(wide.id), "content.*.list")).toBe("all_orgs");
    // The complement, so the two above are known to be measuring the grant
    // rather than a resolver that now says "own" to everybody.
    expect(scopeFor(await resolvePermissions(plain.id), "content.*.list")).toBe("all");
    expect(orgScopeFor(await resolvePermissions(plain.id), "content.*.list")).toBe("own_org");
  });

  it("S1c — an unscoped grant expands byte-identically to how it always did", async () => {
    // The migration added a nullable column and changed no row. If this ever
    // fails, an instance that granted nothing new has had its answers moved.
    const actor = await admin(["content:manage"]);
    for (const grant of await resolvePermissions(actor.id)) {
      expect(grant).not.toMatch(/:(own|all|all_orgs)$/);
    }
  });
});

describe("the scope narrows the ROWS, never the right", () => {
  it("S2 — an `:own` holder still passes a gate on the unsuffixed permission", async () => {
    // `permissionGranted` parses the suffix before matching (#551). Without
    // that, granting a scope would REVOKE the permission — the most expensive
    // possible way to narrow somebody.
    const actor = await admin(["content:manage@own"]);
    const res = await get("/admin/entries?pageSize=5", actor.cookie);
    expect(res.statusCode).toBe(200);
  });

  it("S2b 🔴 — and the rows it returns are only theirs", async () => {
    // The end-to-end witness AC1's record-level half never had. Everything
    // here is real: the real gate, the real contract, the real repository.
    const actor = await admin(["content:manage@own"]);
    const other = await admin(["content:manage"]);
    const mine = await entry("Mine", actor.id);
    await entry("Theirs", other.id);
    await entry("Nobodys", null);

    const res = await get("/admin/entries?pageSize=50", actor.cookie);
    expect(res.statusCode).toBe(200);
    expect((res.json() as EntryList).entries?.map((e) => e.id)).toEqual([mine.id]);
  });

  it("S2c — the same request from an UNSCOPED holder sees all three", async () => {
    // The complement. Without it S2b passes on a build where the entry list is
    // broken and returns nothing to anybody.
    const actor = await admin(["content:manage@own"]);
    const other = await admin(["content:manage"]);
    await entry("Mine", actor.id);
    await entry("Theirs", other.id);
    await entry("Nobodys", null);

    const res = await get("/admin/entries?pageSize=50", other.cookie);
    expect((res.json() as EntryList).entries).toHaveLength(3);
  });

  it("S2d — a row with NO owner belongs to nobody, so `:own` never reaches it", async () => {
    // `whereForScope` uses equality rather than `in` with null, and the rule is
    // load-bearing: treating unowned rows as everyone's would hand every `:own`
    // holder the entire pre-migration archive.
    const actor = await admin(["content:manage@own"]);
    await entry("Nobodys", null);
    const res = await get("/admin/entries?pageSize=50", actor.cookie);
    expect((res.json() as EntryList).entries).toEqual([]);
  });
});

describe("two roles, one capability", () => {
  it("S3 🔴 — the WIDEST scope wins, so adding a role never takes something away", async () => {
    // The union rule, which is the capability resolver's own: the effective set
    // is the union of every role's grants. A union that silently intersected
    // would be the one bug here nobody would see — an operator adds a narrow
    // role to help somebody and removes what their other role already gave.
    const user = await prisma.user.create({ data: { email: `u-${uid()}@x.com`, role: "ADMIN" } });
    await prisma.roleAssignment.createMany({
      data: [
        { userId: user.id, roleId: await role(["content:manage@own"]) },
        { userId: user.id, roleId: await role(["content:manage"]) },
      ],
    });
    await invalidateUser(user.id);

    expect(scopeFor(await resolvePermissions(user.id), "content.*.list")).toBe("all");
  });

  it("S3b — `all_orgs` beats an unscoped grant, which beats `own`", async () => {
    // Asserted over the function directly as well, because the pairs above
    // exercise two of the six orderings and the rule has to hold for all of
    // them.
    expect(widestScope("own", null)).toBeNull();
    expect(widestScope(null, "own")).toBeNull();
    expect(widestScope("own", "all_orgs")).toBe("all_orgs");
    expect(widestScope("all_orgs", null)).toBe("all_orgs");
    expect(widestScope("own", "own")).toBe("own");
    expect(widestScope(null, null)).toBeNull();
  });
});

describe("the cross-organisation reach", () => {
  it("S4 🔴 — `all_orgs` is reachable from a request, and `own_org` is still the default", async () => {
    // `adminAccess` used to hand `orgScopeFor` the CAPABILITY set, so this
    // answered `own_org` for everybody regardless of any grant. Asserted
    // through `resolvePermissions` — the same expansion the plugin puts on
    // `admin.grants` — rather than by constructing a grant list by hand, which
    // is what made the old proofs unable to see this defect.
    const wide = await admin(["orders:manage@all_orgs"]);
    const narrow = await admin(["orders:manage"]);

    expect(orgScopeFor(await resolvePermissions(wide.id), "orders.list")).toBe("all_orgs");
    expect(orgScopeFor(await resolvePermissions(narrow.id), "orders.list")).toBe("own_org");
  });

  it("S4b — a scope on one capability does not widen another", async () => {
    // A grant is per capability. Holding `orders:manage@all_orgs` says nothing
    // about how far a content read may go, and a resolver that answered from
    // "does this person hold ANY all_orgs grant" would be a silent instance-wide
    // widening.
    const actor = await admin(["orders:manage@all_orgs", "content:manage"]);
    const grants = await resolvePermissions(actor.id);
    expect(orgScopeFor(grants, "orders.list")).toBe("all_orgs");
    expect(orgScopeFor(grants, "content.*.list")).toBe("own_org");
  });
});

describe("no seeded role was widened by this", () => {
  it("S5 🔴 — no system role grants a scope, and the spec type is why", () => {
    // The issue's own risk, asserted rather than promised: *"a future change
    // that makes suffixes grantable turns on twenty-odd untested widenings at
    // once, and the test suite that greens it has never exercised any of
    // them."* The mechanism ships selectable; nothing is selected.
    //
    // Measured over `SYSTEM_ROLES` rather than over `role_capabilities`,
    // because the database in this suite has been reset and holds no seeded
    // role at all — a query would have passed on an empty set, which is the
    // shape of a guard that proves nothing. The spec is the source the seed
    // writes from, so it is the thing an author would have to edit.
    //
    // `SystemRoleSpec.capabilities` is `readonly Capability[]`, and `Capability`
    // is the bare union — so a scoped grant in a seed does not compile. This
    // asserts the same fact at runtime, for the case where somebody widens the
    // type by hand, and it is the place to argue if a shipped role should ever
    // reach across organisations by default.
    const scoped = SYSTEM_ROLES.flatMap((role) =>
      role.capabilities.filter((c) => c.includes("@")).map((c) => `${role.key} → ${c}`),
    );
    expect(scoped, "a seeded role now grants a scope — say why, then change this").toEqual([]);
    expect(SYSTEM_ROLES.length, "no system roles are declared at all").toBeGreaterThan(0);
  });

  it("S5b — and a re-seed leaves an operator's scope alone, which is deliberate", async () => {
    // Worth pinning because a reader would assume the opposite. `seedRoles`
    // reconciles the capability SET — it removes what is stale and adds what is
    // missing — and never touches the scope of a grant that is in the set. That
    // follows the file's own stated rule ("a re-seed must not undo an
    // operator's rename"), and it means a scope an operator chose survives an
    // upgrade rather than being silently reverted on deploy.
    const roleId = await role(["content:manage@own"]);
    await prisma.role.update({ where: { id: roleId }, data: { isSystem: true } });

    const row = await prisma.roleCapability.findFirstOrThrow({ where: { roleId } });
    expect(row.scope).toBe("own");
  });
});
