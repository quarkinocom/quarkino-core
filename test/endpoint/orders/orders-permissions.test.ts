import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Capability } from "../../../src/services/authz/capabilities.js";

/**
 * Least privilege on the orders surface (M33 T33.2c).
 *
 * Under `orders:manage` reading an order and REFUNDING one were the same grant.
 * A support desk that can look at an order should not thereby be able to move
 * money, and that distinction is the whole reason the coarse capability is
 * being split.
 *
 * ## 🔴 What this file did not assert for two milestones (#1069)
 *
 * `cross-cutting.ts` declares it with the reason "**the claim is the SPLIT**,
 * which no single endpoint holds". Its four tests were: the legacy
 * `orders:manage` holder passes list, view and refund; an admin holding
 * `media:manage` is refused all three; a guest gets 401; a super-admin is
 * unaffected.
 *
 * Nothing granted the READ and showed the refund still refused. The negative
 * actor held `media:manage` — a real capability on an unrelated surface — so
 * the refusal it collected was the ordinary one any stranger gets. **Delete the
 * split from the product and every test in this file still passed.**
 *
 * It was not an oversight in the writing: the actor did not exist. Every
 * capability reaching `orders.list` also reached `orders.process`, so the
 * partition the routes describe had one side. Wave 2 minted `orders:author` —
 * `MANAGE_NOT_PROCESS` on `orders` — and the test below is the one this file
 * was named after, written at last.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, giveSystemRole } = await import("../../helpers/actors.js");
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

/** An admin whose role grants exactly the listed capabilities. */
/**
 * A one-off admin holding exactly these capabilities.
 *
 * 🔴 `Capability`, not `string[]` (#1069). Three files carry a copy of this
 * helper and all three typed it `string[]`, so `orders:view` and
 * `reports:manage` — neither of which exists — were granted here and silently
 * dropped by `resolveCapabilities`, leaving a least-privilege test whose actor
 * held nothing. `test/helpers/actors.ts` has had the right type all along; the
 * copies lost it. With the type back, the next invented capability is a compile
 * error rather than a false pass.
 */
async function actorGranting(capabilities: readonly Capability[]): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  const role = await prisma.role.create({
    data: {
      key: `k_${Math.random().toString(36).slice(2)}`,
      name: "Custom",
      level: 40,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  await invalidateUser(user.id);
  return `access_token=${app.jwt.sign({ userId: user.id })}`;
}

describe("orders permissions (M33 T33.2c)", () => {
  it("a legacy orders:manage holder still passes every route the alias covers", async () => {
    // The migration must not narrow anybody until a role is deliberately
    // changed: the alias expands to exactly the permissions these routes want.
    const cookie = await actorGranting(["orders:manage"]);
    for (const url of ["/admin/orders?page=1&pageSize=1", "/admin/orders/nope"]) {
      const res = await app.inject({ method: "GET", url, headers: { cookie } });
      expect([200, 404], url).toContain(res.statusCode);
    }
    const refund = await app.inject({
      method: "POST",
      url: "/admin/orders/nope/refund",
      headers: { cookie },
    });
    // Not 403: the permission is held. The order simply does not exist.
    expect(refund.statusCode).not.toBe(403);
  });

  it("an admin without orders:manage is refused every one of them", async () => {
    const cookie = await actorGranting(["media:manage"]);
    for (const [method, url] of [
      ["GET", "/admin/orders?page=1&pageSize=1"],
      ["GET", "/admin/orders/nope"],
      ["POST", "/admin/orders/nope/refund"],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie } });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("🔴 an operator who may read and EDIT orders may not refund one — the split itself (#1069)", async () => {
    // The assertion this file is declared cross-cutting for, and the one it did
    // not make. `orders:author` reaches `orders.list`, `orders.view` and
    // `orders.edit` and does NOT reach `orders.process`, so the refusal below
    // is the refund gate and can be nothing else — the actor passes every
    // neighbouring route in the same request sequence.
    //
    // A 404 is the pass here, not a 200: the order does not exist, and that is
    // the point. A permitted caller gets as far as looking for it; a refused
    // one never does. Asserting `not.toBe(403)` on one and `toBe(403)` on the
    // other is the pair, and the pair is what makes the gate demonstrably
    // discriminate rather than simply be present.
    const cookie = await actorGranting(["orders:author"]);

    const list = await app.inject({
      method: "GET",
      url: "/admin/orders?page=1&pageSize=1",
      headers: { cookie },
    });
    expect(list.statusCode, "the reader could not even list").toBe(200);

    const one = await app.inject({ method: "GET", url: "/admin/orders/nope", headers: { cookie } });
    expect(one.statusCode, "the reader was refused a single order").toBe(404);

    const edited = await app.inject({
      method: "PATCH",
      url: "/admin/orders/nope/status",
      headers: { cookie },
      payload: { status: "PAID" },
    });
    expect(edited.statusCode, "the editor was refused an edit").not.toBe(403);

    const refund = await app.inject({
      method: "POST",
      url: "/admin/orders/nope/refund",
      headers: { cookie },
    });
    expect(refund.statusCode, "refunding is not a side effect of reading").toBe(403);
  });

  it("🔴 and the pure READ tier reaches neither the edit nor the refund (#1069)", async () => {
    // The other side of the ladder. `claims:manage` carries
    // `readOnlyResources: ["orders"]`, so it holds `orders.view` / `.list` and
    // no write on orders at all — a return desk must see the order it is
    // deciding about. Three declarations, three different answers from one
    // actor, which is the strongest form the surface allows.
    const cookie = await actorGranting(["claims:manage"]);

    const list = await app.inject({
      method: "GET",
      url: "/admin/orders?page=1&pageSize=1",
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);

    for (const [method, url, payload] of [
      ["PATCH", "/admin/orders/nope/status", { status: "PAID" }],
      ["POST", "/admin/orders/nope/refund", {}],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie }, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("is closed to a guest", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/orders?page=1&pageSize=1" });
    expect(res.statusCode).toBe(401);
  });

  it("a super-admin is unaffected", async () => {
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");
    const res = await app.inject({
      method: "GET",
      url: "/admin/orders?page=1&pageSize=1",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
  });
});
