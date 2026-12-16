import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * T30.65 — the six `/admin/roles` endpoints (#634), endpoint by endpoint.
 *
 * ## This surface was already covered to an unusual depth
 *
 * Three files in this directory carry 941 lines between them, and between them
 * they meet every one of the bundle's five acceptance criteria:
 *
 *  - `roles.test.ts` — a grant reaching its holder on the very next request and
 *    a revocation refusing it (AC 1); the delete refused with the holder count
 *    named and `?reassignTo=` moving them (AC 2); the system-role refusal and
 *    the re-key refusal (AC 3); an unknown capability refused at BOTH layers
 *    (AC 4); the duplicate-key 409; wholesale role replacement; plus the whole
 *    generic CRUD contract through `describeCrud`.
 *  - `role-guards.test.ts` — five guards, including AC 5 in both directions:
 *    widening a role above the actor, STRIPPING one ("the quiet escalation"),
 *    creating at or above the actor's level, promoting to it, and the subtle
 *    case of an actor editing their own role. Plus the lock-out floor and the
 *    audit's before/after grant sets.
 *  - `grant-expiry.test.ts` — expiry read at resolution time rather than by a
 *    job (#150).
 *
 * Nothing there is repeated here.
 *
 * ## What is missing is the endpoint SHAPE, and that is what this file is
 *
 * Not one of those describe titles is `METHOD /path`, so none of the six rows
 * in `INVENTORY.md` has a test that claims it — `conventions.test.ts` extracts
 * endpoints from describe titles and finds none in these files, which is why no
 * rule fires. The behaviour is proved; the per-endpoint contract is not written
 * down anywhere a reader can find it from the inventory.
 *
 * So this file is one describe per endpoint, carrying the contract classes each
 * one owes and referencing the behaviour rather than restating it.
 *
 * ## The actor matrix, measured before the assertions were written
 *
 * The six routes declare six different permissions — `roles.list`, `.view`,
 * `.create`, `.edit`, `.destroy`, `.permit`. Expanding every one of the 42
 * capabilities through `expandAlias` and asking which of them yields each
 * permission gives the same single answer six times:
 *
 * | permission      | capabilities that grant it |
 * | --------------- | -------------------------- |
 * | `roles.list`    | `users:manage`             |
 * | `roles.view`    | `users:manage`             |
 * | `roles.create`  | `users:manage`             |
 * | `roles.edit`    | `users:manage`             |
 * | `roles.destroy` | `users:manage`             |
 * | `roles.permit`  | `users:manage`             |
 *
 * 🔴 So **no actor on this instance can hold one of them without all six**, and a
 * `forbidden` scenario here cannot attribute its 403 to the permission its title
 * names. The refusals below are honest about that: each says only that an admin
 * holding nothing is refused, which is the strongest claim an actor-driven test
 * can make on a surface whose permissions no fixture separates (#956).
 *
 * What DOES separate actors here is not the capability gate at all. It is the
 * two escalation guards inside the service — the actor's own held set
 * (`assertMayGrant`) and the actor's level against the target role's
 * (`assertOutranks`) — and those take a fixture the shared kit does not provide,
 * because `asAdmin` cannot place an actor at a chosen level. `actorWithRole`
 * below is that fixture, and the scenarios that use it are the only ones in this
 * file where two actors get different answers for a reason other than "one of
 * them holds nothing".
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin, asGuest } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const { systemRoles } = await import("../../../src/services/authz/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
const UNKNOWN = "00000000-0000-4000-8000-000000000000";
let keySequence = 0;
const freshKey = () => `desk_${(keySequence += 1)}_${Math.floor(Math.random() * 1e6)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncReference(systemRoles);
});

/** The actor for this surface: `users:manage` is what all six routes resolve to. */
// `users:manage` reaches every `roles.*` permission; the rest are here because
// `assertMayGrant` refuses an actor granting a capability it does not hold, and
// these tests create roles carrying them. That dependency used to be invisible,
// satisfied by `super_admin` holding 37 capabilities nobody asked for (#1014).
const actor = () => asAdmin(app, ["users:manage", "orders:manage", "media:manage"]);

/**
 * An admin at a CHOSEN level with a CHOSEN grant set — the two dimensions the
 * escalation guards read and the two `asAdmin` cannot express, since it resolves
 * a capability list to whichever seeded system role happens to grant it and that
 * role's level comes with it.
 *
 * Mirrors the fixture in `role-guards.test.ts`, which exists for the same reason.
 */
async function actorWithRole(options: {
  level: number;
  capabilities: readonly string[];
}): Promise<{ cookie: string; id: string; roleId: string }> {
  const base = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: freshKey(),
      name: "Custom",
      level: options.level,
      capabilities: { create: options.capabilities.map((capability) => ({ capability })) },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: base.id, roleId: role.id } });
  await invalidateUser(base.id);
  return { cookie: base.cookie!, id: base.id, roleId: role.id };
}

async function makeRole(cookie: string, over: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/admin/roles",
    headers: { cookie },
    payload: { key: freshKey(), name: "Desk", capabilities: ["orders:manage"], ...over },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { role: { id: string; key: string } }).role;
}

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/roles — the role list", () => {
  it("S1 200 — the page envelope, and every role carries its grant count", async () => {
    const a = await actor();
    await makeRole(a.cookie!);
    const res = await app.inject({
      method: "GET",
      url: "/admin/roles",
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      roles: { key: string; userCount: number }[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(Object.keys(body).sort()).toEqual(["page", "pageSize", "roles", "total"]);
    // The seeded system roles plus the one created here.
    expect(body.total).toBe(body.roles.length);
    expect(body.roles.every((r) => typeof r.userCount === "number")).toBe(true);
  });

  it("S2 400 — a page size beyond the declared maximum is refused, not clamped", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "GET",
      url: "/admin/roles?pageSize=100000",
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 403 — an admin with no capabilities of their own", async () => {
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/roles",
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    expect(asGuest().cookie).toBeUndefined();
    const res = await app.inject({ method: "GET", url: "/admin/roles" });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/roles/capabilities — what a role may be granted", () => {
  const catalogue = (cookie?: string) =>
    app.inject({
      method: "GET",
      url: "/admin/roles/capabilities",
      headers: cookie ? { cookie } : {},
    });

  it("S1 200 — every capability once, sorted, with the unit that declares it", async () => {
    const res = await catalogue((await actor()).cookie!);
    expect(res.statusCode).toBe(200);
    const rows = res.json().capabilities as {
      key: string;
      owner: string;
      grantedTo: string[];
      developerOnly: boolean;
    }[];
    const keys = rows.map((row) => row.key);
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
    expect(new Set(keys).size).toBe(keys.length);
    // The kernel's and a module's, each under its own name.
    expect(rows.find((row) => row.key === "users:manage")).toMatchObject({ owner: "kernel" });
    expect(rows.find((row) => row.key === "orders:manage")).toMatchObject({ owner: "commerce" });
    // A catalogue, not a page: nothing but the list.
    expect(Object.keys(res.json())).toEqual(["capabilities"]);
  });

  it("S2 200 — what it lists is what a role is allowed to be given", async () => {
    const a = await actor();
    const rows = (await catalogue(a.cookie!)).json().capabilities as {
      key: string;
      developerOnly: boolean;
      grantedTo: string[];
    }[];
    // Held by the install tier alone, and said so: no super-admin is listed for it.
    for (const row of rows.filter((entry) => entry.developerOnly)) {
      expect(row.grantedTo, row.key).not.toContain("super_admin");
    }
    // One the actor holds, taken from the catalogue, is accepted by the grant route.
    const role = await makeRole(a.cookie!, { capabilities: [] });
    const granted = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: a.cookie! },
      payload: { capabilities: [rows.find((row) => row.key === "media:manage")!.key] },
    });
    expect(granted.statusCode).toBe(200);
  });

  it("S3 401 — a guest", async () => {
    expectError(await catalogue(asGuest().cookie), 401, "UNAUTHORIZED");
  });

  it("S4 403 — an admin holding nothing", async () => {
    expectError(await catalogue((await asBareAdmin(app)).cookie!), 403, "FORBIDDEN");
  });
});

describe("GET /admin/roles/{id} — one role", () => {
  it("S1 200 — the grants and how many people hold it", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const res = await app.inject({
      method: "GET",
      url: `/admin/roles/${role.id}`,
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      role: {
        id: role.id,
        key: role.key,
        capabilities: ["orders:manage"],
        userCount: 0,
        isSystem: false,
      },
    });
  });

  it("S2 404 — an id that is not a role", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "GET",
      url: `/admin/roles/${UNKNOWN}`,
      headers: { cookie: a.cookie! },
    });
    expectError(res, 404);
  });

  it("S3 403 — an admin with no capabilities of their own", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: `/admin/roles/${role.id}`,
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const res = await app.inject({ method: "GET", url: `/admin/roles/${role.id}` });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("POST /admin/roles — creating one", () => {
  it("S1 201 — the round-trip, and a new role is not a system role", async () => {
    const a = await actor();
    const key = freshKey();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: a.cookie! },
      payload: { key, name: "Desk", description: "Front desk", capabilities: ["orders:manage"] },
    });
    expect(res.statusCode).toBe(201);
    const id = (res.json() as { role: { id: string } }).role.id;
    // `isSystem` is the flag that makes a role undeletable and un-rekeyable, so
    // a created role arriving with it set would be a one-way door.
    await expectPersisted("role", { id }, { key, name: "Desk", isSystem: false });
  });

  it("S2 400 — a key that is not lower-snake, and nothing is written", async () => {
    // A key is an address: it appears in a URL, a config file and a grant
    // string. `describeCrud` proves the 400 names the field; what is asserted
    // here is that the refusal wrote nothing.
    const a = await actor();
    const before = await prisma.role.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: a.cookie! },
      payload: { key: "Front Desk!", name: "Desk" },
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.role.count()).toBe(before);
  });

  it("S3 403 — an admin with no capabilities of their own, and nothing is written", async () => {
    const bare = await asBareAdmin(app);
    const before = await prisma.role.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: bare.cookie! },
      payload: { key: freshKey(), name: "Desk" },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.role.count()).toBe(before);
  });

  it("S4 401 — no cookie, and nothing is written", async () => {
    const before = await prisma.role.count();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      payload: { key: freshKey(), name: "Desk" },
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.role.count()).toBe(before);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/roles/{id} — editing one", () => {
  it("S1 200 — the round-trip on the label fields", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!, { name: "Desk" });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${role.id}`,
      headers: { cookie: a.cookie! },
      payload: { name: "Front desk", description: "Renamed" },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "role",
      { id: role.id },
      { name: "Front desk", description: "Renamed", key: role.key },
    );
  });

  it("S2 404 — an id that is not a role", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${UNKNOWN}`,
      headers: { cookie: a.cookie! },
      payload: { name: "x" },
    });
    expectError(res, 404);
  });

  it("S3 403 — an admin with no capabilities, and the role is unchanged", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!, { name: "Desk" });
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${role.id}`,
      headers: { cookie: bare.cookie! },
      payload: { name: "Hijacked" },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("role", { id: role.id }, { name: "Desk" });
  });

  it("S4 401 — no cookie, and the role is unchanged", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!, { name: "Desk" });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${role.id}`,
      payload: { name: "Hijacked" },
    });
    expect(res.statusCode).toBe(401);
    await expectPersisted("role", { id: role.id }, { name: "Desk" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("DELETE /admin/roles/{id} — removing one", () => {
  it("S1 204 — the round-trip on a role nobody holds", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${role.id}`,
      headers: { cookie: a.cookie! },
    });
    expect([200, 204]).toContain(res.statusCode);
    await expectGone("role", { id: role.id });
  });

  it("S2 404 — a `reassignTo` that is not a role leaves everything alone (AC2)", async () => {
    // The half of AC 2 the existing suite does not reach: it proves the 409 and
    // proves a VALID `reassignTo` moves the holders. This is the invalid target,
    // and the assertion is about the holder rather than the status — a delete
    // that succeeded here would strand somebody's access, which is precisely
    // what "nobody's access disappears as a side effect" forbids.
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const holder = await asBareAdmin(app);
    const assigned = await app.inject({
      method: "PUT",
      url: `/admin/users/${holder.id}/roles`,
      headers: { cookie: a.cookie! },
      payload: { roleIds: [role.id] },
    });
    expect(assigned.statusCode).toBe(200);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${role.id}?reassignTo=${UNKNOWN}`,
      headers: { cookie: a.cookie! },
    });
    expectError(res, 404);
    await expectPersisted("role", { id: role.id }, {});
    const held = await prisma.roleAssignment.findMany({ where: { userId: holder.id } });
    expect(held.map((h) => h.roleId)).toEqual([role.id]);
  });

  it("S3 204 — a `reassignTo` that is not a role is IGNORED when nobody holds the role", async () => {
    // Measured, and recorded rather than filed: the target is validated only
    // when it is needed. The outcome is right — the role goes, nobody is
    // stranded — but a caller who mistyped the target is told nothing. Worth
    // knowing before somebody reads S2 and concludes the parameter is always
    // checked.
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${role.id}?reassignTo=${UNKNOWN}`,
      headers: { cookie: a.cookie! },
    });
    expect([200, 204]).toContain(res.statusCode);
    await expectGone("role", { id: role.id });
  });

  it("S4 404 — an id that is not a role", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${UNKNOWN}`,
      headers: { cookie: a.cookie! },
    });
    expectError(res, 404);
  });

  it("S5 403 — an admin with no capabilities, and the role survives", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${role.id}`,
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
    await expectPersisted("role", { id: role.id }, {});
  });

  it("S6 401 — no cookie, and the role survives", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!);
    const res = await app.inject({ method: "DELETE", url: `/admin/roles/${role.id}` });
    expect(res.statusCode).toBe(401);
    await expectPersisted("role", { id: role.id }, {});
  });

  // 🔴 #965, CLOSED and now pinned. These two were written against the behaviour
  // the issue asks for and skipped while it was open — "the delete answers 204,
  // the holder ends up in the level-90 role, and their request to a surface
  // gated on `settings:manage` goes 403 → 200". The repair landed; the skips did
  // not come off with it, so for the whole of that time a privilege-escalation
  // fix had no test, and the test that proves it was sitting here switched off.
  //
  // W7.13 swept for exactly this shape (`npm run issues:stale-skips`) and found
  // eight, of which these are the most expensive two.
  it("S7 403 — `reassignTo` may not name a role the actor does not outrank", async () => {
    // 🔴 The escalation this endpoint performs and does not guard.
    //
    // `?reassignTo=` ASSIGNS a role to everybody who held the doomed one. That
    // is the same act as `PUT /admin/users/{id}/roles`, in bulk — and that route
    // runs `assertOutranks` over every role it puts on somebody, plus every role
    // it takes off, with a comment naming the quiet direction. Here the guard is
    // run against the role being DELETED and never against the role the holders
    // land in, which is the only one of the two that grants anything.
    //
    // So the actor needs authority over a role at level 10 and gets to hand out
    // one at level 90, holding capabilities they do not hold themselves.
    const escalator = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const doomed = await prisma.role.create({
      data: { key: freshKey(), name: "Doomed", level: 10 },
    });
    const above = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Above",
        level: 90,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    const holder = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: holder.id, roleId: doomed.id } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed.id}?reassignTo=${above.id}`,
      headers: { cookie: escalator.cookie },
    });
    expect(res.statusCode).toBe(403);
    // The status is the smaller half. What must not have happened is the grant.
    expect(
      await prisma.roleAssignment.count({ where: { userId: holder.id, roleId: above.id } }),
    ).toBe(0);
    await expectPersisted("role", { id: doomed.id }, {});
  });

  // 🔴 Pinned with S7 above, and for the same reason — #965.
  //
  // What it measured while the defect stood: the actor's DIRECT attempt to grant
  // itself `settings:manage`, via `PUT /admin/roles/{own}/capabilities`, was
  // refused 403 by `assertMayGrant`; the same actor then reached 200 on the same
  // capability through this route, seconds later. That pair was the whole
  // finding, and it is what these two now hold shut.
  it("S8 403 — and the actor may not ride the reassignment up themselves", async () => {
    // 🔴 Why S7 is an escalation rather than a mis-grant to somebody else.
    //
    // Nothing stops the actor holding the doomed role as well as their own: the
    // level guard reads the MAXIMUM over their roles, so a level-50 operator who
    // also holds the level-10 role still outranks it and may delete it. The
    // reassignment then moves every holder — including them — into the target.
    //
    // The observable is deliberately a REQUEST rather than a row. A row says the
    // assignment exists; a 200 from a surface gated on `settings:manage`, which
    // this actor could not grant to a role and answered 403 a moment earlier,
    // says the capability resolver now agrees.
    const escalator = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const doomed = await prisma.role.create({
      data: { key: freshKey(), name: "Doomed", level: 10 },
    });
    await prisma.roleAssignment.create({
      data: { userId: escalator.id, roleId: doomed.id },
    });
    const above = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Above",
        level: 90,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    await invalidateUser(escalator.id);

    const settings = () =>
      app.inject({ method: "GET", url: "/admin/settings/", headers: { cookie: escalator.cookie } });
    // The baseline, and it is load-bearing: without it "403 afterwards" and
    // "403 throughout" are the same measurement.
    expect((await settings()).statusCode).toBe(403);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed.id}?reassignTo=${above.id}`,
      headers: { cookie: escalator.cookie },
    });
    expect(res.statusCode).toBe(403);
    expect((await settings()).statusCode).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PUT /admin/roles/{id}/capabilities — replacing the grants", () => {
  it("S1 200 — the round-trip, and the grant reaches the holder on the next request (AC1)", async () => {
    // The existing suite proves both directions of this already, and proves them
    // properly — its revocation scenario asserts the ALLOWED state before
    // revoking, so it is not a before/after pair that would read the same if the
    // cache never changed at all.
    //
    // What is added here is the third state. A replace that both adds and
    // removes has to be checked on both edges in ONE sequence: a grant that
    // arrives while the dropped one lingers is a cache that appends rather than
    // replaces, and neither of the two-state scenarios can see it.
    const a = await actor();
    const role = await makeRole(a.cookie!, { capabilities: ["orders:manage"] });
    const holder = await asBareAdmin(app);
    await app.inject({
      method: "PUT",
      url: `/admin/users/${holder.id}/roles`,
      headers: { cookie: a.cookie! },
      payload: { roleIds: [role.id] },
    });

    const orders = () =>
      app.inject({
        method: "GET",
        url: "/admin/orders?page=1&pageSize=1",
        headers: { cookie: holder.cookie! },
      });
    const media = () =>
      app.inject({
        method: "GET",
        url: "/admin/media?page=1&pageSize=1",
        headers: { cookie: holder.cookie! },
      });

    expect((await orders()).statusCode).toBe(200);
    expect((await media()).statusCode).toBe(403);

    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: a.cookie! },
      payload: { capabilities: ["media:manage"] },
    });
    expect(res.statusCode).toBe(200);

    // Both edges, on the very next request, with no TTL waited out: the new
    // grant is live AND the old one is gone.
    expect((await media()).statusCode).toBe(200);
    expect((await orders()).statusCode).toBe(403);

    const stored = await prisma.roleCapability.findMany({ where: { roleId: role.id } });
    expect(stored.map((c) => c.capability)).toEqual(["media:manage"]);
  });

  it("S2 404 — an id that is not a role", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${UNKNOWN}/capabilities`,
      headers: { cookie: a.cookie! },
      payload: { capabilities: [] },
    });
    expectError(res, 404);
  });

  it("S3 400 — a capability the enum does not declare, and the grants are unchanged", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!, { capabilities: ["orders:manage"] });
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: a.cookie! },
      payload: { capabilities: ["orders:manage", "not:a:capability"] },
    });
    expect(res.statusCode).toBe(400);
    // The valid one travelled in the same request; a partial apply would leave
    // the role in a state nobody asked for.
    const stored = await prisma.roleCapability.findMany({ where: { roleId: role.id } });
    expect(stored.map((c) => c.capability)).toEqual(["orders:manage"]);
  });

  it("S4 403 — an admin with no capabilities, and the grants are unchanged", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!, { capabilities: ["orders:manage"] });
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: bare.cookie! },
      payload: { capabilities: ["users:manage"] },
    });
    expect(res.statusCode).toBe(403);
    const stored = await prisma.roleCapability.findMany({ where: { roleId: role.id } });
    expect(stored.map((c) => c.capability)).toEqual(["orders:manage"]);
  });

  it("S5 401 — no cookie, and the grants are unchanged", async () => {
    const a = await actor();
    const role = await makeRole(a.cookie!, { capabilities: ["orders:manage"] });
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      payload: { capabilities: ["users:manage"] },
    });
    expect(res.statusCode).toBe(401);
    const stored = await prisma.roleCapability.findMany({ where: { roleId: role.id } });
    expect(stored.map((c) => c.capability)).toEqual(["orders:manage"]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
/**
 * The collapse, asserted rather than read off the alias file (#956).
 *
 * Every `forbidden` scenario above is weaker than its title suggests, and this
 * is the reason stated as a test: one grant opens all six routes, so there is no
 * actor anywhere on this instance for whom two of these permissions differ.
 *
 * It is written as a measurement of what is true today, not as a claim about
 * what should be. If #956 is answered by narrowing `users:manage` — the way
 * `stocktake:manage` is already narrowed to withhold `process`, with its reason
 * in a comment above it — this goes red, and it goes red pointing at exactly the
 * routes that changed hands. That is the outcome to want from it.
 */
describe("one capability opens all six of these routes (#956)", () => {
  it("grants list, view, create, edit, destroy and permit together", async () => {
    const a = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const target = await prisma.role.create({
      data: { key: freshKey(), name: "Target", level: 10 },
    });
    const h = { cookie: a.cookie };

    const answers = {
      list: (await app.inject({ method: "GET", url: "/admin/roles", headers: h })).statusCode,
      view: (await app.inject({ method: "GET", url: `/admin/roles/${target.id}`, headers: h }))
        .statusCode,
      permit: (
        await app.inject({
          method: "PUT",
          url: `/admin/roles/${target.id}/capabilities`,
          headers: h,
          payload: { capabilities: ["users:manage"] },
        })
      ).statusCode,
      edit: (
        await app.inject({
          method: "PATCH",
          url: `/admin/roles/${target.id}`,
          headers: h,
          payload: { name: "Renamed" },
        })
      ).statusCode,
      create: (
        await app.inject({
          method: "POST",
          url: "/admin/roles",
          headers: h,
          payload: { key: freshKey(), name: "Made", capabilities: [] },
        })
      ).statusCode,
      destroy: (
        await app.inject({ method: "DELETE", url: `/admin/roles/${target.id}`, headers: h })
      ).statusCode,
    };

    // Not `not.toBe(403)` six times: a 404 or a 500 would satisfy that while
    // saying nothing about the gate. Each route's own success status, named.
    expect(answers).toEqual({
      list: 200,
      view: 200,
      permit: 200,
      edit: 200,
      create: 201,
      destroy: 204,
    });
  });
});
