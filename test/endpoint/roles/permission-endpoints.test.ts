import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * T30.68 — the five permission and user-role endpoints (#637), endpoint by
 * endpoint.
 *
 * ## What was already here, and it is the strongest coverage this lane has met
 *
 *  - `permissions.test.ts` — the grouped matrix, the developer tier FLAGGED
 *    rather than omitted (AC 2), a content type created a moment ago appearing
 *    with no restart (AC 1), the localised labels with `Content-Language`, the
 *    missing translation degrading to the baseline, and the catalogue's own
 *    closure: every permission it advertises is one the catalogue would accept.
 *  - `permission-explain.test.ts` — AC 3 as a full matrix: four system roles
 *    against seven real routes, asserting `allowed` equals `statusCode !== 403`,
 *    with `order_workflow.config` as the sharp pair because `orders:manage`
 *    grants reading the workflow graph and not rewiring it. It asserts
 *    `allowed > 0 && denied > 0`, so it cannot pass vacuously. Plus the five
 *    first-refusal cases and the closed actor shape (AC 4).
 *  - `roles.test.ts` and `grant-expiry.test.ts` — the wholesale replace, the
 *    expiry surviving it, the end date taking effect with no sweep, and the
 *    lock-out floor refusing a bounded last `instance:manage` holder (AC 5, 6).
 *
 * Nothing above is repeated. What was missing is the endpoint SHAPE — no
 * describe title is `METHOD /path`, so `conventions.test.ts` mapped none of the
 * five `INVENTORY.md` rows — and the contract classes around it.
 *
 * ## The actor matrix, and the gate on this surface that no actor can trip
 *
 * All five routes declare `roles.view` or `roles.permit`, and both expand from
 * `users:manage` alone (#956). So a 403 here says only that an admin holding
 * nothing is refused.
 *
 * 🔴 It goes further on `GET /admin/permissions/explain`. Asking about somebody
 * other than yourself is documented as additionally requiring `users.view` — and
 * `users.view` comes from `users:manage` too, the same grant that carries
 * `roles.view`. **No actor can hold one without the other, so that second gate
 * can never be the thing that refuses.** The existing suite knows this and says
 * so in a comment, proving the self case through the path that omits `userId`
 * rather than through an actor that lacks the capability. Recorded here because
 * it is the same collapse wearing a different shape: not two permissions a test
 * cannot tell apart, but a guard that is unreachable.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin, asGuest } = await import("../../helpers/actors.js");
const { systemRoles } = await import("../../../src/services/authz/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
const UNKNOWN_USER = "usr_does_not_exist";
let seq = 0;
const freshKey = () => `pk_${(seq += 1)}_${Math.floor(Math.random() * 1e6)}`;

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

/** The actor for this surface: `users:manage` is what all five routes resolve to. */
const actor = () => asAdmin(app, ["users:manage"]);

async function roleWith(capabilities: readonly string[], level = 10): Promise<string> {
  const created = await prisma.role.create({
    data: { key: freshKey(), name: "Role", level },
  });
  if (capabilities.length > 0) {
    await prisma.roleCapability.createMany({
      data: capabilities.map((capability) => ({ roleId: created.id, capability })),
    });
  }
  return created.id;
}

/** A subject to administer: holds a role, so there is something to replace. */
async function subjectHolding(roleId: string) {
  const user = await asBareAdmin(app);
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId } });
  await invalidateUser(user.id);
  return user;
}

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/permissions — the vocabulary", () => {
  it("S1 200 — every permission this bundle's own routes declare is in the catalogue", async () => {
    // The direction the existing closure test does not run. It proves the
    // catalogue only advertises permissions the catalogue accepts; this proves
    // the ROUTES only declare permissions the catalogue advertises.
    //
    // A route naming a permission no capability expands to is a gate nobody can
    // pass, which is indistinguishable from one that works until somebody needs
    // to pass it — the #691 shape, and `legacy-aliases.ts` has a comment saying
    // so beside the entry that was added to end it.
    const a = await actor();
    const res = await app.inject({
      method: "GET",
      url: "/admin/permissions",
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json() as {
      groups: { resources: { actions: { permission: string }[] }[] }[];
    };
    const advertised = new Set(
      body.groups.flatMap((g) => g.resources.flatMap((r) => r.actions.map((a) => a.permission))),
    );
    // Not vacuous: the catalogue is generated at read time, and an empty one
    // would satisfy nothing below but would satisfy a `not.toContain` written
    // the other way round.
    expect(advertised.size).toBeGreaterThan(50);
    for (const declared of ["roles.view", "roles.permit", "users.view"]) {
      expect(advertised.has(declared), `${declared} is declared by a route in this bundle`).toBe(
        true,
      );
    }
  });

  it("S2 403 — an admin with no capabilities of their own", async () => {
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/permissions",
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S3 401 — no cookie", async () => {
    expect(asGuest().cookie).toBeUndefined();
    const res = await app.inject({ method: "GET", url: "/admin/permissions" });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/permissions/explain — why a request would be refused", () => {
  it("S1 200 — it agrees with the gate on `roles.permit`, the verb the existing matrix omits", async () => {
    // The existing agreement matrix covers six list permissions plus
    // `order_workflow.config`. It does not cover `permit` — the right to grant
    // rights — which is this bundle's own write verb, and the one whose
    // explanation an operator is most likely to be reading.
    //
    // Both sides asserted, because an agreement test that only ever sees
    // `false === false` has compared nothing.
    const asker = await actor();
    const target = await subjectHolding(await roleWith([]));
    const explain = async (cookie: string, userId: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/permissions/explain?permission=roles.permit&userId=${userId}`,
        headers: { cookie },
      });
      return { status: res.statusCode, allowed: (res.json() as { allowed: boolean }).allowed };
    };
    const gate = async (cookie: string, userId: string) =>
      (
        await app.inject({
          method: "PUT",
          url: `/admin/users/${userId}/roles`,
          headers: { cookie },
          payload: { roleIds: [] },
        })
      ).statusCode;

    const denied = await explain(asker.cookie!, target.id);
    expect(denied.status).toBe(200);
    expect(denied.allowed).toBe(false);
    expect(await gate(target.cookie!, target.id)).toBe(403);

    const allowed = await explain(asker.cookie!, asker.id);
    expect(allowed.allowed).toBe(true);
    expect(await gate(asker.cookie!, target.id)).not.toBe(403);
  });

  it("S2 400 — the `permission` query parameter is required", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "GET",
      url: "/admin/permissions/explain",
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(400);
  });

  it("S3 403 — an admin with no capabilities of their own", async () => {
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/permissions/explain?permission=orders.list",
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/permissions/explain?permission=orders.list",
    });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/users/{id}/roles — what one account holds", () => {
  it("S1 200 — an EXPIRED grant is listed and flagged, not hidden", async () => {
    // 🔴 The one read on this surface that deliberately does NOT filter by
    // expiry, and `grant-expiry-reads.test.ts` carries it as a written
    // exemption rather than an omission. The reason is in the service: a panel
    // that cannot show "expired last Tuesday" leaves an operator staring at a
    // person who has quietly lost access for no visible reason.
    //
    // Both grants in one response, because "the expired one is present" and
    // "the live one is present" are different claims and a list containing only
    // one of them would satisfy a weaker assertion.
    const a = await actor();
    const live = await roleWith(["orders:manage"]);
    const lapsed = await roleWith(["media:manage"]);
    const subject = await subjectHolding(live);
    await prisma.roleAssignment.create({
      data: { userId: subject.id, roleId: lapsed, expiresAt: new Date(Date.now() - 86_400_000) },
    });
    await invalidateUser(subject.id);

    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${subject.id}/roles`,
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      roles: { id: string; expired: boolean }[];
      capabilities: string[];
    };
    expect(body.roles.map((r) => r.id).sort()).toEqual([live, lapsed].sort());
    expect(body.roles.find((r) => r.id === lapsed)!.expired).toBe(true);
    expect(body.roles.find((r) => r.id === live)!.expired).toBe(false);
    // And the capability set is the other half: listed does not mean effective.
    expect(body.capabilities).toContain("orders:manage");
    expect(body.capabilities).not.toContain("media:manage");
  });

  it("S2 404 — an id that is not a user", async () => {
    const a = await actor();
    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${UNKNOWN_USER}/roles`,
      headers: { cookie: a.cookie! },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S3 403 — an admin with no capabilities of their own", async () => {
    const bare = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: `/admin/users/${bare.id}/roles`,
      headers: { cookie: bare.cookie! },
    });
    expect(res.statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    const subject = await subjectHolding(await roleWith([]));
    const res = await app.inject({ method: "GET", url: `/admin/users/${subject.id}/roles` });
    expect(res.statusCode).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PUT /admin/users/{id}/roles — replacing what they hold", () => {
  it("S1 200 — the round-trip, and the response's capability set is the NEW one", async () => {
    // AC 5's third clause. The roles array is the easy half; `capabilities` is
    // the resolved answer, and a replace that wrote the rows and returned a
    // pre-write resolution would satisfy any assertion about `roles` alone.
    // The actor holds `media:manage`: handing out a role grants what it
    // carries (F-026).
    const a = await asAdmin(app, ["users:manage", "media:manage"]);
    const before = await roleWith(["orders:manage"]);
    const after = await roleWith(["media:manage"]);
    const subject = await subjectHolding(before);

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${subject.id}/roles`,
      headers: { cookie: a.cookie! },
      payload: { roleIds: [after] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { roles: { id: string }[]; capabilities: string[] };
    expect(body.roles.map((r) => r.id)).toEqual([after]);
    expect(body.capabilities).toContain("media:manage");
    expect(body.capabilities).not.toContain("orders:manage");

    // The rows, independently of what the response said.
    const held = await prisma.roleAssignment.findMany({
      where: { userId: subject.id },
      select: { roleId: true },
    });
    expect(held.map((h) => h.roleId)).toEqual([after]);
  });

  it("S2 404 — an id that is not a user, and nothing is written", async () => {
    const a = await actor();
    const role = await roleWith([]);
    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${UNKNOWN_USER}/roles`,
      headers: { cookie: a.cookie! },
      payload: { roleIds: [role] },
    });
    expect(res.statusCode).toBe(404);
    expect(await prisma.roleAssignment.count({ where: { roleId: role } })).toBe(0);
  });

  it("S3 403 — an admin with no capabilities, and the assignment is unchanged", async () => {
    const bare = await asBareAdmin(app);
    const held = await roleWith(["orders:manage"]);
    const subject = await subjectHolding(held);
    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${subject.id}/roles`,
      headers: { cookie: bare.cookie! },
      payload: { roleIds: [] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.roleAssignment.count({ where: { userId: subject.id } })).toBe(1);
  });

  it("S4 401 — no cookie, and the assignment is unchanged", async () => {
    const held = await roleWith(["orders:manage"]);
    const subject = await subjectHolding(held);
    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${subject.id}/roles`,
      payload: { roleIds: [] },
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.roleAssignment.count({ where: { userId: subject.id } })).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("PATCH /admin/users/{id}/roles/{roleId} — bounding one grant", () => {
  it("S1 200 — the round-trip on both edges, and the capability goes with the date", async () => {
    // Its own endpoint rather than a field on the wholesale replace, so the
    // round trip is checked in both directions in ONE sequence: setting a date
    // in the past must drop the capability, and removing it must bring it back.
    // A test that only set the date would pass against a write that never
    // resolved, and one that only removed it would pass against a no-op.
    // The actor holds `orders:manage`: taking the date off again hands the
    // role's capabilities back out, which asks for them (F-026).
    const a = await asAdmin(app, ["users:manage", "orders:manage"]);
    const held = await roleWith(["orders:manage"]);
    const subject = await subjectHolding(held);
    const capabilities = async () => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/users/${subject.id}/roles`,
        headers: { cookie: a.cookie! },
      });
      return (res.json() as { capabilities: string[] }).capabilities;
    };
    const bound = (expiresAt: string | null) =>
      app.inject({
        method: "PATCH",
        url: `/admin/users/${subject.id}/roles/${held}`,
        headers: { cookie: a.cookie! },
        payload: { expiresAt },
      });

    expect(await capabilities()).toContain("orders:manage");
    expect((await bound(new Date(Date.now() - 60_000).toISOString())).statusCode).toBe(200);
    expect(await capabilities()).not.toContain("orders:manage");
    expect((await bound(null)).statusCode).toBe(200);
    expect(await capabilities()).toContain("orders:manage");
  });

  it("S2 404 — a role the account does not hold", async () => {
    const a = await actor();
    const subject = await subjectHolding(await roleWith([]));
    const unheld = await roleWith([]);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${subject.id}/roles/${unheld}`,
      headers: { cookie: a.cookie! },
      payload: { expiresAt: null },
    });
    expect(res.statusCode).toBe(404);
  });

  it("S3 400 — an `expiresAt` that is not a date, and the grant is unbounded still", async () => {
    const a = await actor();
    const held = await roleWith([]);
    const subject = await subjectHolding(held);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${subject.id}/roles/${held}`,
      headers: { cookie: a.cookie! },
      payload: { expiresAt: "not-a-date" },
    });
    expect(res.statusCode).toBe(400);
    const row = await prisma.roleAssignment.findFirstOrThrow({
      where: { userId: subject.id, roleId: held },
    });
    expect(row.expiresAt).toBeNull();
  });

  it("S4 403 — an admin with no capabilities, and the grant is unbounded still", async () => {
    const bare = await asBareAdmin(app);
    const held = await roleWith([]);
    const subject = await subjectHolding(held);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${subject.id}/roles/${held}`,
      headers: { cookie: bare.cookie! },
      payload: { expiresAt: new Date().toISOString() },
    });
    expect(res.statusCode).toBe(403);
    const row = await prisma.roleAssignment.findFirstOrThrow({
      where: { userId: subject.id, roleId: held },
    });
    expect(row.expiresAt).toBeNull();
  });

  it("S5 401 — no cookie, and the grant is unbounded still", async () => {
    const held = await roleWith([]);
    const subject = await subjectHolding(held);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${subject.id}/roles/${held}`,
      payload: { expiresAt: new Date().toISOString() },
    });
    expect(res.statusCode).toBe(401);
    const row = await prisma.roleAssignment.findFirstOrThrow({
      where: { userId: subject.id, roleId: held },
    });
    expect(row.expiresAt).toBeNull();
  });
});
