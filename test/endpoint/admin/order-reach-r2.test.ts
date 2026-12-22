import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");

/**
 * F-641: each order handler asks for the reach of the permission its own route
 * declares at the door. A grant that is scoped to one organisation under the
 * door's permission and wide under another one must not reach another
 * organisation's order through the wider one.
 */
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
});

async function twoOrganizations() {
  const tag = Math.random().toString(36).slice(2, 8);
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  const make = (organizationId: string) =>
    createOrder({
      organizationId,
      userId: null,
      email: "buyer@example.test",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
    });
  return { a, ours: await make(a.id), theirs: await make(b.id) };
}

describe("PATCH /admin/orders/{id}/status — F-641: the reach is the door's (orders.edit)", () => {
  it("🔴 an operator wide under orders.edit and narrow under orders.process is answered by the door's reach", async () => {
    const { a, theirs } = await twoOrganizations();
    const move = (headers: Record<string, string>) =>
      app.inject({
        method: "PATCH",
        url: `/admin/orders/${theirs.id}/status`,
        headers,
        payload: { status: "cancelled" },
      });
    const own = await asOperatorIn(app, a, ["orders:author@own"] as never);
    expectError(await move(own.headers), 404);
    // Wide under the door's permission, narrow under the one the handler used to ask:
    // the order is in reach, and what refuses is the workflow's own capability gate.
    const wide = await asOperatorIn(app, a, [
      "orders:author@all_orgs",
      "orders:manage@own",
    ] as never);
    const res = await move(wide.headers);
    expect(res.statusCode, "the handler still asked another permission's reach").not.toBe(404);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } })).stateKey).toBe(
      theirs.stateKey,
    );
  });
});

describe("POST /admin/orders/{id}/handover — F-641: the reach is the door's (orders.process)", () => {
  it("🔴 404s another organisation's order for a grant that is own-organisation under orders.process and wide under order_desk.edit", async () => {
    const { a, theirs } = await twoOrganizations();
    const operator = await asOperatorIn(app, a, [
      "orders:manage@own",
      "order_desk:manage@all_orgs",
    ] as never);
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${theirs.id}/handover`,
      headers: operator.headers,
      payload: { handedOverTo: "Somebody" },
    });
    expectError(res, 404);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } })).handedOverTo).toBe(
      null,
    );
  });
});
