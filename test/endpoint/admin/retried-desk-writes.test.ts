import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

/**
 * #172 — the desk writes the panel still had to lock against a double send.
 *
 * Adding a line to a placed order, a refund, a claim's decision and its
 * transition, and an order's status move take an optional `Idempotency-Key`,
 * as the draft writes of #132 do: a repeat after a lost answer is the first
 * answer again, and a client that sends no key is judged as before.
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
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");

let app: FastifyInstance;
let cookie: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  cookie = (await asAdmin(app, ["orders:manage"])).cookie;
});

async function paidOrder() {
  seq += 1;
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.com",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: `R-${seq}`, unitPriceCents: 10000 }],
  });
  return prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "paid", paymentStatus: "PAID", paidAt: new Date(), paidCents: 10000 },
  });
}

describe("#172: the desk writes declare Idempotency-Key", () => {
  it("🔴 #172: each operation carries the header in the OpenAPI document", () => {
    const spec = app.swagger() as unknown as {
      paths: Record<
        string,
        Record<string, { operationId?: string; parameters?: { in: string; name: string }[] }>
      >;
    };
    const headerOf = new Map<string, boolean>();
    for (const methods of Object.values(spec.paths)) {
      for (const operation of Object.values(methods)) {
        if (!operation.operationId) continue;
        headerOf.set(
          operation.operationId,
          (operation.parameters ?? []).some(
            (p) => p.in === "header" && p.name.toLowerCase() === "idempotency-key",
          ),
        );
      }
    }
    const wanted = [
      "addOrderLine",
      "refundOrder",
      "updateOrderStatus",
      "decideClaimItem",
      "transitionClaim",
    ];
    expect(wanted.filter((id) => headerOf.get(id) !== true)).toEqual([]);
  });
});

describe("PATCH /admin/orders/{id}/status — #172: a retried move is made once", () => {
  const move = (id: string, key?: string) =>
    app.inject({
      method: "PATCH",
      url: `/admin/orders/${id}/status`,
      headers: { cookie, ...(key ? { "idempotency-key": key } : {}) },
      payload: { status: "handed_to_courier", expectedState: "paid" },
    });

  it("🔴 #172: the same key answers the first move again, and writes nothing more", async () => {
    const order = await paidOrder();
    const key = "5d0b9a3e-3c51-4e0a-9a7e-0a5f2b1c7d01";
    const events = () => prisma.orderEvent.count({ where: { orderId: order.id } });
    const first = await move(order.id, key);
    const afterFirst = await events();
    const again = await move(order.id, key);

    expect(first.statusCode, first.body).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(await events()).toBe(afterFirst);
  });

  it("without a key it is as before: the repeat is judged, and refused as stale", async () => {
    const order = await paidOrder();
    expect((await move(order.id)).statusCode).toBe(200);
    expect((await move(order.id)).statusCode).toBe(409);
  });
});

describe("#172: what If-Match carries is said in the OpenAPI document", () => {
  type Parameter = { in: string; name: string; description?: string };
  type Spec = {
    paths: Record<string, Record<string, { operationId?: string; parameters?: Parameter[] }>>;
    components: {
      schemas: Record<string, { properties?: Record<string, { description?: string }> }>;
    };
  };
  const operation = (spec: Spec, id: string) =>
    Object.values(spec.paths)
      .flatMap((methods) => Object.values(methods))
      .find((one) => one.operationId === id)!;

  it("🔴 #172: convertReservation's If-Match names the draft's version, and a draft write's too", () => {
    const spec = app.swagger() as unknown as Spec;
    for (const id of ["convertReservation", "addOrderDraftLine"]) {
      const ifMatch = (operation(spec, id).parameters ?? []).find(
        (p) => p.in === "header" && p.name.toLowerCase() === "if-match",
      );
      expect(ifMatch?.description ?? "", id).toMatch(/`version`/);
    }
  });
});
