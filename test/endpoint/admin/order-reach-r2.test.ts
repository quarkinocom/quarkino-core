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
  it("🔴 an operator holding orders.edit and not orders.process 404s another organisation's", async () => {
    const { a, ours, theirs } = await twoOrganizations();
    const operator = await asOperatorIn(app, a, ["orders:author@own"] as never);
    const move = (id: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/orders/${id}/status`,
        headers: operator.headers,
        payload: { status: "cancelled" },
      });
    // The handler asked for the reach of orders.process, which this operator
    // does not hold: another organisation's order was a 403 about a permission
    // the door never asked for, not the 404 the door's own reach gives. Whether
    // the workflow lets this operator make the move is the workflow's answer.
    expect((await move(ours.id)).statusCode).not.toBe(404);
    expectError(await move(theirs.id), 404);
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
