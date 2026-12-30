import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Roles, grants and assignment (M33 T33.1c).
 *
 * The generic classes come from `describeCrud`; what is written out here is
 * what is genuinely this resource's own — that a grant reaches its holder on
 * the very next request, that deleting a role people hold is refused rather
 * than silently removing their access, and that a key cannot be re-pointed.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asBareAdmin, asGuest } = await import("../../helpers/actors.js");
const { describeCrud } = await import("../../helpers/crud.js");
const { systemRoles } = await import("../../../src/services/authz/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { expectError } = await import("../../helpers/contract.js");
const { acceptInvitation, hashToken } =
  await import("../../../src/services/organization/invitation.service.js");
const { lockAdministratorFloor } = await import("../../../src/services/authz/guards.js");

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

let keySequence = 0;
const freshKey = () => `warehouse_${(keySequence += 1)}_${Math.floor(Math.random() * 1e6)}`;

describeCrud(() => app, {
  resource: "admin roles",
  base: "/admin/roles",
  model: "role",
  authorized: () => asAdmin(app, ["users:manage"]),
  unauthorized: () => asAdminWithout(app, "users:manage"),
  create: {
    payload: () => ({ key: freshKey(), name: "Warehouse" }),
    persisted: (payload) => ({ key: payload.key, name: "Warehouse", isSystem: false }),
    // An uppercase key is refused: a key is an address, and addresses are
    // lower-snake so they are safe in a URL, a config file and a grant string.
    invalid: { payload: { key: "Warehouse!", name: "Warehouse" }, field: "key" },
  },
  update: { payload: () => ({ name: "Warehouse team" }), method: "PATCH" },
  remove: {},
  idFrom: (body) => (body as { role?: { id?: string } }).role?.id,
});

describe("PUT /admin/roles/{id}/capabilities — what is this resource's own (M33 T33.1c)", () => {
  // `users:manage` for the `roles.*` permissions; the other two because
  // `assertMayGrant` refuses granting what the actor does not hold, and these
  // tests put both into the roles they create (#1014).
  async function admin() {
    return asAdmin(app, ["users:manage", "orders:manage", "shipping:manage"]);
  }

  it("a role created and assigned takes effect without a restart", async () => {
    const actor = await admin();
    const key = freshKey();

    const created = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key, name: "Warehouse", capabilities: ["orders:manage", "shipping:manage"] },
    });
    expect(created.statusCode).toBe(201);
    const roleId = created.json().role.id;
    expect(created.json().role.capabilities).toEqual(["orders:manage", "shipping:manage"]);

    // A brand-new admin with no capabilities of their own.
    const target = await asBareAdmin(app);
    const assigned = await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [roleId] },
    });
    expect(assigned.statusCode).toBe(200);

    // Exactly those two, and nothing else — resolved live, not from a restart.
    expect(assigned.json().capabilities).toEqual(["orders:manage", "shipping:manage"]);

    // And the gate agrees on the very next request they make.
    const allowed = await app.inject({
      method: "GET",
      url: "/admin/orders?page=1&pageSize=1",
      headers: { cookie: target.cookie },
    });
    expect(allowed.statusCode).toBe(200);

    const refused = await app.inject({
      method: "GET",
      url: "/admin/users?page=1&pageSize=1",
      headers: { cookie: target.cookie },
    });
    expect(refused.statusCode).toBe(403);
  });

  it("revoking a grant refuses the holder's very next request", async () => {
    const actor = await admin();
    const created = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Desk", capabilities: ["orders:manage"] },
    });
    const roleId = created.json().role.id;

    const target = await asBareAdmin(app);
    await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [roleId] },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/orders?page=1&pageSize=1",
          headers: { cookie: target.cookie },
        })
      ).statusCode,
    ).toBe(200);

    await app.inject({
      method: "PUT",
      url: `/admin/roles/${roleId}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: [] },
    });

    // No TTL is waited out: authorisation is never eventually-consistent.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/orders?page=1&pageSize=1",
          headers: { cookie: target.cookie },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("refuses a duplicate key with a 409", async () => {
    const actor = await admin();
    const key = freshKey();
    const payload = { key, name: "Warehouse" };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/admin/roles",
          headers: { cookie: actor.cookie },
          payload,
        })
      ).statusCode,
    ).toBe(201);

    const second = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload,
    });
    expect(second.statusCode).toBe(409);
    expectError(second, 409);
  });

  it("refuses to delete a role people hold, and names how many", async () => {
    const actor = await admin();
    const created = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Held", capabilities: ["orders:manage"] },
    });
    const roleId = created.json().role.id;
    const target = await asBareAdmin(app);
    await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [roleId] },
    });

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${roleId}`,
      headers: { cookie: actor.cookie },
    });
    expect(refused.statusCode).toBe(409);
    // The count is in the message, so an operator knows the size of what they
    // are about to do rather than being told "no".
    expect(JSON.stringify(refused.json())).toContain("1");
    // Nothing was removed.
    expect(await prisma.role.findUnique({ where: { id: roleId } })).not.toBeNull();
  });

  it("moves the holders when the caller says where to", async () => {
    const actor = await admin();
    const doomed = (
      await app.inject({
        method: "POST",
        url: "/admin/roles",
        headers: { cookie: actor.cookie },
        payload: { key: freshKey(), name: "Doomed", capabilities: ["orders:manage"] },
      })
    ).json().role.id;
    const successor = (
      await app.inject({
        method: "POST",
        url: "/admin/roles",
        headers: { cookie: actor.cookie },
        payload: { key: freshKey(), name: "Successor", capabilities: ["shipping:manage"] },
      })
    ).json().role.id;

    const target = await asBareAdmin(app);
    await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [doomed] },
    });

    const deleted = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed}?reassignTo=${successor}`,
      headers: { cookie: actor.cookie },
    });
    expect(deleted.statusCode).toBe(204);

    const after = await app.inject({
      method: "GET",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
    });
    expect(after.json().roles.map((r: { id: string }) => r.id)).toEqual([successor]);
    expect(after.json().capabilities).toEqual(["shipping:manage"]);
  });

  it("🔴 F-302: a role used only inside an organisation is still assigned, and its members move with it", async () => {
    const actor = await admin();
    const mk = async (name: string) =>
      (
        await app.inject({
          method: "POST",
          url: "/admin/roles",
          headers: { cookie: actor.cookie },
          payload: { key: freshKey(), name, capabilities: ["orders:manage"] },
        })
      ).json().role.id as string;
    const doomed = await mk("Doomed");
    const successor = await mk("Successor");
    const org = await prisma.organization.create({ data: { key: `o-${freshKey()}`, name: "O" } });
    const member = await asBareAdmin(app);
    await prisma.membership.create({
      data: { userId: member.id, organizationId: org.id, roleId: doomed },
    });

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed}`,
      headers: { cookie: actor.cookie },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.key).toBe("role.still_assigned");
    expect(await prisma.role.findUnique({ where: { id: doomed } })).not.toBeNull();
    expect(
      (
        await prisma.membership.findFirstOrThrow({
          where: { userId: member.id, organizationId: org.id },
        })
      ).roleId,
    ).toBe(doomed);

    const moved = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed}?reassignTo=${successor}`,
      headers: { cookie: actor.cookie },
    });
    expect(moved.statusCode).toBe(204);
    expect(
      (
        await prisma.membership.findFirstOrThrow({
          where: { userId: member.id, organizationId: org.id },
        })
      ).roleId,
    ).toBe(successor);
  });

  describe("#260: an open invitation is a grant with a delay on it", () => {
    const mk = async (actor: { cookie: string }, name: string, capabilities = ["orders:manage"]) =>
      (
        await app.inject({
          method: "POST",
          url: "/admin/roles",
          headers: { cookie: actor.cookie },
          payload: { key: freshKey(), name, capabilities },
        })
      ).json().role.id as string;
    const DAY = 86_400_000;
    let tokens = 0;
    const invite = async (roleId: string, over: Record<string, unknown> = {}) => {
      const organization = await prisma.organization.create({
        data: { key: `o-${freshKey()}`, name: "O" },
      });
      const token = `token-${(tokens += 1)}-${freshKey()}`;
      const row = await prisma.organizationInvitation.create({
        data: {
          organizationId: organization.id,
          email: `invited-${tokens}@example.com`,
          roleId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + DAY),
          ...over,
        },
      });
      return { ...row, token };
    };
    const remove = (actor: { cookie: string }, id: string, reassignTo?: string) =>
      app.inject({
        method: "DELETE",
        url: `/admin/roles/${id}${reassignTo ? `?reassignTo=${reassignTo}` : ""}`,
        headers: { cookie: actor.cookie },
      });
    const roleOf = async (id: string) =>
      (await prisma.organizationInvitation.findUniqueOrThrow({ where: { id } })).roleId;

    it("is counted in the refusal, and moved by reassignTo to whoever accepts it", async () => {
      const actor = await admin();
      const doomed = await mk(actor, "Doomed");
      const successor = await mk(actor, "Successor");
      const first = await invite(doomed);
      const second = await invite(doomed);

      const refused = await remove(actor, doomed);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.key).toBe("role.still_assigned");
      expect(refused.json().error.message).toContain("2 person(s)");
      expect(refused.json().error.details).toEqual({ count: 2 });
      expect(await roleOf(first.id)).toBe(doomed);

      expect((await remove(actor, doomed, successor)).statusCode).toBe(204);
      expect(await prisma.role.findUnique({ where: { id: doomed } })).toBeNull();
      expect(await roleOf(first.id)).toBe(successor);
      expect(await roleOf(second.id)).toBe(successor);

      const invitee = await prisma.user.create({ data: { email: first.email } });
      await acceptInvitation(first.token, { id: invitee.id, email: invitee.email });
      const membership = await prisma.membership.findFirstOrThrow({
        where: { userId: invitee.id, organizationId: first.organizationId },
      });
      expect(membership.roleId).toBe(successor);
    });

    it("the target is judged when only invitations name the role", async () => {
      const actor = await admin();
      const doomed = await mk(actor, "Doomed");
      const beyond = await prisma.role.create({
        data: {
          key: freshKey(),
          name: "Beyond",
          capabilities: { create: [{ capability: "settings:manage" }] },
        },
      });
      const open = await invite(doomed);

      const refused = await remove(actor, doomed, beyond.id);
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error.key).toBe("role.cannot_grant_capability_you_lack");
      expect(await roleOf(open.id)).toBe(doomed);
    });

    it("one that was revoked, was accepted or has expired holds nothing back", async () => {
      const actor = await admin();
      const doomed = await mk(actor, "Doomed");
      await invite(doomed, { revokedAt: new Date() });
      await invite(doomed, { acceptedAt: new Date() });
      await invite(doomed, { expiresAt: new Date(Date.now() - DAY) });

      expect((await remove(actor, doomed)).statusCode).toBe(204);
    });

    it("one sent while the deletion waits is refused, not stripped", async () => {
      const actor = await admin();
      const doomed = await mk(actor, "Doomed");
      let deletion: ReturnType<typeof remove> | undefined;
      let open: Awaited<ReturnType<typeof invite>> | undefined;
      // The rendezvous: the deletion has counted nobody and waits for the
      // administrators' lock, which this transaction holds.
      await prisma.$transaction(
        async (tx) => {
          await lockAdministratorFloor(tx);
          deletion = remove(actor, doomed);
          void deletion.then(() => undefined);
          await vi.waitFor(async () => {
            const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
              SELECT count(*)::int AS waiting FROM pg_locks l
                JOIN pg_database d ON d.oid = l.database
               WHERE l.locktype = 'advisory' AND NOT l.granted
                 AND d.datname = current_database()`;
            expect(row!.waiting).toBeGreaterThan(0);
          });
          open = await invite(doomed);
        },
        { timeout: 15_000 },
      );
      const answered = await deletion!;
      expect(answered.statusCode).toBe(409);
      expect(answered.json().error.key).toBe("role.still_assigned");
      expect(await roleOf(open!.id)).toBe(doomed);
    });
  });

  it("refuses to delete a system role", async () => {
    const actor = await admin();
    await syncReference(systemRoles);
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${editor.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(refused.statusCode).toBe(409);
    expect(await prisma.role.findUnique({ where: { id: editor.id } })).not.toBeNull();
  });

  it("will not re-key a role — a key is an address, not a label", async () => {
    const actor = await admin();
    const key = freshKey();
    const roleId = (
      await app.inject({
        method: "POST",
        url: "/admin/roles",
        headers: { cookie: actor.cookie },
        payload: { key, name: "Stable" },
      })
    ).json().role.id;

    // `key` is not in the update schema, and the schema is strict (#530).
    const attempted = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${roleId}`,
      headers: { cookie: actor.cookie },
      payload: { key: "something_else" },
    });
    expect(attempted.statusCode).toBe(400);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: roleId } })).key).toBe(key);
  });

  it("refuses an unknown capability at BOTH layers", async () => {
    const actor = await admin();
    // At the route the enum catches it first — a request-shape error, 400.
    const viaRoute = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Bad", capabilities: ["orders:destroy_everything"] },
    });
    expect(viaRoute.statusCode).toBe(400);

    // And the service refuses independently, so a caller that bypasses the
    // route — a script, another service — is refused too, naming the offender.
    const { setRoleCapabilities } =
      await import("../../../src/services/authz/role-admin.service.js");
    const roleId = (
      await app.inject({
        method: "POST",
        url: "/admin/roles",
        headers: { cookie: actor.cookie },
        payload: { key: freshKey(), name: "Fine" },
      })
    ).json().role.id;
    // The actor id is the third argument. It was missing, and the call passed
    // anyway: `assertKnownCapabilities` throws the 422 this asserts BEFORE
    // `resolveActorAuthority(actorId)` is reached. So the test was right by
    // accident — reorder those two guards and it would have failed with a
    // TypeError about `undefined` instead of proving anything (#543).
    await expect(
      setRoleCapabilities(roleId, ["orders:destroy_everything"], actor.id),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("replaces a user's roles wholesale, dropping the ones left out", async () => {
    // A super-admin: since F-026 handing out `editor` and `support` asks for
    // what they carry, and this describe's operator holds three capabilities.
    const actor = await asAdmin(app);
    await syncReference(systemRoles);
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });
    const support = await prisma.role.findUniqueOrThrow({ where: { key: "support" } });
    const target = await asBareAdmin(app);

    await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [editor.id, support.id] },
    });
    const both = await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [support.id] },
    });
    expect(both.json().roles.map((r: { key: string }) => r.key)).toEqual(["support"]);
    expect(await prisma.roleAssignment.count({ where: { userId: target.id } })).toBe(1);
  });

  it("refuses an unknown role id when assigning", async () => {
    const actor = await admin();
    const target = await asBareAdmin(app);
    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: ["role_that_does_not_exist"] },
    });
    expect(res.statusCode).toBe(422);
  });

  it("is closed to a guest and to an admin without users:manage", async () => {
    const guest = asGuest();
    expect((await app.inject({ method: "GET", url: "/admin/roles", headers: {} })).statusCode).toBe(
      401,
    );
    expect(guest.cookie).toBeUndefined();

    const weak = await asAdminWithout(app, "users:manage");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/roles",
          headers: { cookie: weak.cookie },
        })
      ).statusCode,
    ).toBe(403);
  });
});

describe("PUT /admin/roles/{id}/capabilities — a grant may carry a scope (#989)", () => {
  // Written as a wire contract because the scope has three places it can be
  // lost silently: the schema could refuse it, the writer could store the bare
  // name, and a scope CHANGE could be skipped as a duplicate. Each is a
  // scenario below, and each would have left the role holding the unscoped
  // grant while the response looked like success.
  async function admin() {
    return asAdmin(app, ["users:manage", "orders:manage"]);
  }

  const rowScope = async (roleId: string) =>
    (
      await prisma.roleCapability.findUniqueOrThrow({
        where: { roleId_capability: { roleId, capability: "orders:manage" } },
      })
    ).scope;

  async function createWith(cookie: string, capabilities: string[]) {
    return app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie },
      payload: { key: freshKey(), name: "Scoped", capabilities },
    });
  }

  const put = (cookie: string, roleId: string, capabilities: string[]) =>
    app.inject({
      method: "PUT",
      url: `/admin/roles/${roleId}/capabilities`,
      headers: { cookie },
      payload: { capabilities },
    });

  it("S1 201 — a scoped grant is stored as a scope and read back in the form it was written", async () => {
    const actor = await admin();
    const created = await createWith(actor.cookie, ["orders:manage@own"]);
    expect(created.statusCode).toBe(201);
    // Read back as written, so a panel that round-trips the array does not
    // silently drop the scope on its next save.
    expect(created.json().role.capabilities).toEqual(["orders:manage@own"]);
    // And stored as a SCOPE, not as a capability named `orders:manage@own` —
    // which the resolver would not recognise and would drop.
    expect(await rowScope(created.json().role.id)).toBe("own");
  });

  it("S2 🔴 200 — changing only the scope changes the row, in both directions", async () => {
    // The trap: the primary key is `(roleId, capability)` and the writer
    // inserts with `skipDuplicates`, so a grant whose only change is its scope
    // would be skipped as a duplicate — the old, WIDER grant standing while the
    // response said otherwise.
    const actor = await admin();
    const roleId = (await createWith(actor.cookie, ["orders:manage@own"])).json().role.id;

    expect((await put(actor.cookie, roleId, ["orders:manage@all_orgs"])).statusCode).toBe(200);
    expect(await rowScope(roleId)).toBe("all_orgs");

    const back = await put(actor.cookie, roleId, ["orders:manage"]);
    expect(back.json().role.capabilities).toEqual(["orders:manage"]);
    expect(await rowScope(roleId)).toBeNull();
  });

  it("🔴 F-305: a scope change leaves both values in the grant's history", async () => {
    const actor = await admin();
    const roleId = (await createWith(actor.cookie, ["orders:manage@own"])).json().role.id;

    expect((await put(actor.cookie, roleId, ["orders:manage"])).statusCode).toBe(200);

    const record = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "role_capability", targetId: `${roleId}:orders:manage` },
      include: { fields: true },
      orderBy: { occurredAt: "desc" },
    });
    const scope = record.fields.find((f) => f.field === "scope");
    expect(scope, "the scope is a tracked field").toBeDefined();
    expect(scope).toMatchObject({ oldValue: "own", newValue: null, valuesRecorded: true });
  });

  it("S3 422 — one capability named twice is refused, not guessed at", async () => {
    const actor = await admin();
    const roleId = (await createWith(actor.cookie, ["orders:manage"])).json().role.id;
    const envelope = expectError(
      await put(actor.cookie, roleId, ["orders:manage", "orders:manage@own"]),
      422,
    );
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("capabilities");
    // Nothing moved.
    expect(await rowScope(roleId)).toBeNull();
  });

  it("S4 400 — a scope the column does not accept is refused by the schema", async () => {
    // `@all` resolves to the same pair as no suffix at all, so the vocabulary
    // leaves it out; accepting it would store two spellings of one state.
    const actor = await admin();
    const roleId = (await createWith(actor.cookie, ["orders:manage"])).json().role.id;
    expectError(await put(actor.cookie, roleId, ["orders:manage@all"]), 400);
  });

  it("S5 🔴 — the holder's very next request sees the new scope", async () => {
    // The cache is the other place a scope change could be lost: it now stores
    // the scoped form (key v2), and a bust that missed a scope-only change would
    // leave the old reach live until the TTL.
    const actor = await admin();
    const roleId = (await createWith(actor.cookie, ["orders:manage"])).json().role.id;
    const holder = await asBareAdmin(app);
    await app.inject({
      method: "PUT",
      url: `/admin/users/${holder.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [roleId] },
    });
    const { resolvePermissions } =
      await import("../../../src/services/authz/permission-resolver.js");
    expect((await resolvePermissions(holder.id)).some((g) => g.endsWith(":all_orgs"))).toBe(false);

    await put(actor.cookie, roleId, ["orders:manage@all_orgs"]);

    const after = await resolvePermissions(holder.id);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((g) => g.endsWith(":all_orgs"))).toBe(true);
  });
});
