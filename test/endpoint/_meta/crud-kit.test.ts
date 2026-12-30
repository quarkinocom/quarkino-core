import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Kit self-test (M30 T30.6) — `describeCrud` against a real resource.
 *
 * This is **not** an endpoint bundle and it is not the `/admin/menus` scenario
 * document; that belongs to T30.38 and is not being written yet. It exists
 * because a generator nobody has run is a liability: the whole risk with
 * `describeCrud` is that it quietly asserts less than it appears to, and the
 * only way to know is to point it at a live resource and watch the named tests
 * appear and pass.
 *
 * `/admin/menus` is the subject purely because it is the plainest CRUD surface
 * in the back office — slug + name, a real capability, a hard delete.
 */
const queues = vi.hoisted(() => {
  const fn = () => ({ add: vi.fn() });
  return {
    reservationReleaseQueue: fn(),
    notificationDeliveryQueue: fn(),
    contentScheduleQueue: fn(),
    revalidationQueue: fn(),
    securityRetentionQueue: fn(),
    exchangeRateQueue: fn(),
    orderAutoTransitionQueue: fn(),
    commerceOpsAlertQueue: fn(),
    scheduleReservationRelease: vi.fn(),
    scheduleContentSweep: vi.fn(),
    scheduleSecurityRetention: vi.fn(),
    scheduleExchangeRateRefresh: vi.fn(),
    scheduleOrderAutoTransitions: vi.fn(),
    scheduleCommerceOpsAlerts: vi.fn(),
    scheduleInvoiceOverdueSweep: vi.fn(),
  };
});
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { prisma } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, roleGranting, roleWithout } =
  await import("../../helpers/actors.js");
const { describeCrud } = await import("../../helpers/crud.js");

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

let slugCounter = 0;

describeCrud(() => app, {
  resource: "admin menus",
  base: "/admin/menus",
  model: "menu",
  authorized: () => asAdmin(app, ["menus:manage"]),
  unauthorized: () => asAdminWithout(app, "menus:manage"),
  idFrom: (body) => (body as { menu?: { id?: string } }).menu?.id,
  create: {
    payload: () => {
      slugCounter += 1;
      return { slug: `kit-${slugCounter}`, name: `Kit menu ${slugCounter}` };
    },
    invalid: { payload: { name: "no slug here" }, field: "slug" },
  },
  update: { payload: () => ({ name: "Renamed by the kit" }) },
  remove: {},
});

/**
 * The actor helpers carry the reasoning that makes a `forbidden` scenario
 * meaningful, so they are asserted directly rather than only through the
 * generated tests above.
 */
describe("actors — capability resolution", () => {
  it("grants the least-privileged role that satisfies the ask", () => {
    // EDITOR holds menus:manage, so an admin actor for it must not be a SUPER_ADMIN —
    // otherwise every forbidden scenario in the back office would be untestable.
    expect(roleGranting(["menus:manage"])).toBe("editor");
    expect(roleGranting(["orders:manage"])).toBe("fulfillment");
  });

  it("climbs to a role that covers a combination no single lower role holds", () => {
    expect(roleGranting(["menus:manage", "orders:manage"])).toBe("super_admin");
  });

  it("finds a role that lacks a capability, for the forbidden class", () => {
    expect(roleWithout("menus:manage")).not.toBe("super_admin");
    expect(roleWithout("menus:manage")).toBe("fulfillment");
  });

  it("refuses a capability no role grants, rather than returning something over-privileged", () => {
    expect(() => roleGranting(["not:a:capability" as never])).toThrow(/no admin role grants/);
  });

  it("answers a developer-only capability with a SUPER_ADMIN, which is the tier boundary", async () => {
    const actor = await asAdminWithout(app, "instance:manage");
    // The tier boundary is now expressed as the role the actor HOLDS.
    const held = await prisma.roleAssignment.findMany({
      where: { userId: actor.id },
      select: { role: { select: { key: true } } },
    });
    expect(held.map((h) => h.role.key)).toEqual(["super_admin"]);
  });
});
