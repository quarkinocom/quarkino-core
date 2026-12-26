import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #301: every write that can take an organisation's last administrator away is
 * refused, not only the two that act on the membership.
 *
 * An administrator is a membership, the role it names and the account behind
 * it, so a role edited or deleted and an account closed, erased or demoted
 * each take one away. One scenario per path, each with the same shape: refused
 * while nobody else administers the organisation, nothing written, and allowed
 * once somebody does.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { absorbAccounts } = await import("../../../src/services/account/merge/absorb.js");

const KEY = "organization.would_leave_no_administrator";
let app: FastifyInstance;
let operator: { id: string; cookie: string };

const unique = () => Math.random().toString(36).slice(2, 10);

async function role(capabilities: string[], level = 10): Promise<string> {
  const row = await prisma.role.create({
    data: {
      key: `r_${unique()}`,
      name: "Role",
      level,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  return row.id;
}

async function organization(name: string) {
  return prisma.organization.create({ data: { key: `${name}-${unique()}`, name } });
}

/** An operator whose only power is the role they hold in these organisations. */
async function administrator(roleId: string, organizationIds: string[]): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `a-${unique()}@x.com`,
      role: "ADMIN",
      memberships: {
        create: organizationIds.map((organizationId) => ({ organizationId, roleId })),
      },
    },
  });
  return user.id;
}

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: object) =>
  app.inject({
    method,
    url,
    headers: { cookie: operator.cookie },
    ...(body ? { payload: body } : {}),
  });

const administers = (organizationId: string) =>
  prisma.membership.count({
    where: {
      organizationId,
      status: "ACTIVE",
      expiresAt: null,
      user: { role: "ADMIN", status: "ACTIVE", deletedAt: null },
      role: { capabilities: { some: { capability: "memberships:manage" } } },
    },
  });

const refusal = (res: Awaited<ReturnType<typeof call>>) => {
  expect(res.statusCode, res.body).toBe(409);
  const { error } = res.json() as {
    error: { key: string; details: { organizations: { id: string }[]; total: number } };
  };
  expect(error.key).toBe(KEY);
  return error.details;
};

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  const held = await role(
    [
      "instance:manage",
      "users:manage",
      "users:merge",
      "organizations:manage",
      "memberships:manage",
      "orders:manage",
    ],
    100,
  );
  const user = await prisma.user.create({
    data: { email: "op@x.com", role: "ADMIN", roleAssignments: { create: { roleId: held } } },
  });
  // A second one, so that the instance's own floor never decides here.
  await prisma.user.create({
    data: { email: "op2@x.com", role: "ADMIN", roleAssignments: { create: { roleId: held } } },
  });
  operator = { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
});

describe("#301: a role", () => {
  it("🔴 edited: `memberships:manage` cannot be taken out of the role the last administrator holds", async () => {
    const acme = await organization("Acme");
    const admins = await role(["memberships:manage", "orders:manage"]);
    await administrator(admins, [acme.id]);

    const url = `/admin/roles/${admins}/capabilities`;
    const details = refusal(await call("PUT", url, { capabilities: ["orders:manage"] }));
    expect(details).toEqual({
      organizations: [{ id: acme.id, key: acme.key, name: "Acme" }],
      total: 1,
    });
    expect(await prisma.roleCapability.count({ where: { roleId: admins } })).toBe(2);

    // An edit that keeps it is nobody's loss.
    expect((await call("PUT", url, { capabilities: ["memberships:manage"] })).statusCode).toBe(200);
    // And once somebody administers through another role, it may go.
    await administrator(await role(["memberships:manage"]), [acme.id]);
    expect((await call("PUT", url, { capabilities: ["orders:manage"] })).statusCode).toBe(200);
  });

  it("🔴 deleted: its holders cannot be moved to a role that administers nothing", async () => {
    const [acme, beta] = [await organization("Acme"), await organization("Beta")];
    const admins = await role(["memberships:manage"]);
    await administrator(admins, [acme.id, beta.id]);
    // Beta has another administrator, by another role: only Acme is lost.
    await administrator(await role(["memberships:manage"]), [beta.id]);
    const plain = await role(["orders:manage"]);

    const details = refusal(await call("DELETE", `/admin/roles/${admins}?reassignTo=${plain}`));
    expect(details.organizations.map((o) => o.id)).toEqual([acme.id]);
    expect(await prisma.role.count({ where: { id: admins } })).toBe(1);
    expect(await prisma.membership.count({ where: { roleId: admins } })).toBe(2);

    const other = await role(["memberships:manage"]);
    const moved = await call("DELETE", `/admin/roles/${admins}?reassignTo=${other}`);
    expect(moved.statusCode, moved.body).toBeLessThan(300);
    expect(await administers(acme.id)).toBe(1);
  });
});

describe("#301: an account", () => {
  const paths = {
    deactivated: (id: string) => call("POST", `/admin/users/${id}/deactivate`),
    erased: (id: string) => call("DELETE", `/admin/users/${id}`),
    demoted: (id: string) => call("PATCH", `/admin/users/${id}/role`, { role: "CUSTOMER" }),
  };

  it.each(Object.keys(paths) as (keyof typeof paths)[])(
    "🔴 %s: refused while it is an organisation's last administrator, and allowed after another is made",
    async (path) => {
      const [acme, beta] = [await organization("Acme"), await organization("Beta")];
      const admins = await role(["memberships:manage"]);
      const last = await administrator(admins, [acme.id, beta.id]);
      const before = await prisma.user.findUniqueOrThrow({ where: { id: last } });

      const details = refusal(await paths[path](last));
      expect(details.organizations.map((o) => o.id)).toEqual([acme.id, beta.id].sort());
      expect(await prisma.user.findUniqueOrThrow({ where: { id: last } })).toEqual(before);

      await administrator(admins, [acme.id, beta.id]);
      const done = await paths[path](last);
      expect(done.statusCode, done.body).toBeLessThan(300);
      expect(await administers(acme.id)).toBe(1);
    },
  );

  it("the bulk rehearsal says what the act will refuse", async () => {
    const acme = await organization("Acme");
    const last = await administrator(await role(["memberships:manage"]), [acme.id]);
    const res = await call("POST", "/admin/bulk/users", {
      action: "delete",
      ids: [last],
      dryRun: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toContain(KEY);
  });

  it("an erasure asked for has a way on: archiving the organisation lets its one administrator go", async () => {
    const acme = await organization("Acme");
    const last = await administrator(await role(["memberships:manage"]), [acme.id]);
    refusal(await call("DELETE", `/admin/users/${last}`));

    // A suspension is meant to be lifted, so it changes nothing.
    const organizationUrl = `/admin/organizations/${acme.id}`;
    expect((await call("PATCH", organizationUrl, { status: "SUSPENDED" })).statusCode).toBe(200);
    refusal(await call("DELETE", `/admin/users/${last}`));

    expect((await call("PATCH", organizationUrl, { status: "ARCHIVED" })).statusCode).toBe(200);
    expect((await call("DELETE", `/admin/users/${last}`)).statusCode).toBe(204);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: last } })).deletedAt).not.toBeNull();
  });

  it("does not apply to a merge: an administrator is on neither side of one", async () => {
    const acme = await organization("Acme");
    const last = await administrator(await role(["memberships:manage"]), [acme.id]);
    const other = await prisma.user.create({ data: { email: "other@x.com" } });
    await expect(
      absorbAccounts({
        fromUserId: last,
        intoUserId: other.id,
        actor: { kind: "admin", userId: operator.id },
        reason: "same person",
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await administers(acme.id)).toBe(1);
  });
});

describe("#301: the organisations' locks", () => {
  const key = (id: string) => "organization:administrators:" + id;

  /** Until a session is seen waiting for an advisory lock: its arrival, not a delay. */
  async function somebodyWaits(): Promise<void> {
    await vi.waitFor(
      async () => {
        const [row] = await prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks l
            JOIN pg_database d ON d.oid = l.database AND d.datname = current_database()
           WHERE l.locktype = 'advisory' AND NOT l.granted`;
        expect(row!.n).toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 20 },
    );
  }

  /**
   * With one organisation's lock held by the test, start the act, wait until
   * it is waiting, and say whether the other organisation's lock is free.
   */
  async function otherIsFreeWhile(held: string, other: string, act: () => Promise<unknown>) {
    let running: Promise<unknown> | undefined;
    const free = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key(held)}))`;
        running = act();
        await somebodyWaits();
        const [row] = await tx.$queryRaw<{ free: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext(${key(other)})) AS free`;
        return row!.free;
      },
      { timeout: 20_000 },
    );
    await running;
    return free;
  }

  it.each(["role", "account"] as const)(
    "🔴 are taken in ascending order of id by a write to a %s that reaches two",
    async (path) => {
      const ids = [(await organization("Acme")).id, (await organization("Beta")).id].sort();
      const [low, high] = ids as [string, string];
      const act = async () => {
        // Joined highest first, so that the order is the lock's and not the rows'.
        const admins = await role(["memberships:manage"]);
        const user = await administrator(admins, [high, low]);
        return path === "role"
          ? () => call("PUT", `/admin/roles/${admins}/capabilities`, { capabilities: [] })
          : () => call("POST", `/admin/users/${user}/deactivate`);
      };
      // Waiting at the lowest, it holds nothing above it; at the highest, it holds the lowest.
      expect(await otherIsFreeWhile(low, high, await act())).toBe(true);
      expect(await otherIsFreeWhile(high, low, await act())).toBe(false);
    },
  );

  it("🔴 an account closed while the other administrator is being removed does not leave nobody", async () => {
    const acme = await organization("Acme");
    const admins = await role(["memberships:manage"]);
    const [a, b] = [await administrator(admins, [acme.id]), await administrator(admins, [acme.id])];
    // Both are waiting at the lock before either may count.
    let both: Promise<Awaited<ReturnType<typeof call>>[]> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key(acme.id)}))`;
        both = Promise.all([
          call("POST", `/admin/users/${a}/deactivate`),
          call("DELETE", `/admin/organizations/${acme.id}/members/${b}`),
        ]);
        await vi.waitFor(
          async () => {
            const [row] = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_locks l
                JOIN pg_database d ON d.oid = l.database AND d.datname = current_database()
               WHERE l.locktype = 'advisory' AND NOT l.granted`;
            expect(row!.n).toBe(2);
          },
          { timeout: 10_000, interval: 20 },
        );
      },
      { timeout: 20_000 },
    );
    expect((await both!).map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await administers(acme.id)).toBe(1);
  });
});
