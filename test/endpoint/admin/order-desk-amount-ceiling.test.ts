import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { giveSystemRole } = await import("../../helpers/actors.js");
const { seedShop, makeProduct } = await import("../checkout/_fixtures.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");

/**
 * The amount ceiling on the order desk (B2). A draft's total is built from
 * lines the operator adds one at a time, so a draft that fits can be taken past
 * the 32-bit columns by one more line: that is a 422 with a key, not a 500.
 */
let app: FastifyInstance;
let desk: string;
let customerId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  bustWorkflowCache();
  vi.clearAllMocks();
  await seedShop();
  await bustCurrencyCache();
  const operator = await prisma.user.create({
    data: { email: "desk@example.test", role: "ADMIN" },
  });
  await giveSystemRole(operator.id, "super_admin");
  desk = `access_token=${app.jwt.sign({ userId: operator.id })}`;
  customerId = (await prisma.user.create({ data: { email: "buyer@example.test" } })).id;
});

describe("POST /admin/orders/drafts/{id}/lines — a draft whose total the columns cannot hold", () => {
  it("refuses the line that would pass the ceiling with 422 `money.amount_too_large`", async () => {
    const first = await makeProduct("desk-big-1", 1_200_000_000);
    const second = await makeProduct("desk-big-2", 1_200_000_000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: desk },
      payload: { userId: customerId, lines: [{ productEntryId: first.id }] },
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    const draft = created.json().order as { id: string };
    const { version } = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/lines`,
      headers: { cookie: desk, "if-match": String(version) },
      payload: { productEntryId: second.id },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    const lines = await prisma.orderLine.count({ where: { orderId: draft.id } });
    expect(lines, "the refused line was not kept").toBe(1);
  });
});

describe("the desk's other two ways past the ceiling", () => {
  async function aDraft() {
    const product = await makeProduct("desk-other", 1_200_000_000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: desk },
      payload: { userId: customerId, lines: [{ productEntryId: product.id }] },
    });
    const id = created.json().order.id as string;
    const { version } = await prisma.order.findUniqueOrThrow({ where: { id } });
    return { id, headers: { cookie: desk, "if-match": String(version) } };
  }

  it("a free line that would pass it is 422 and not kept", async () => {
    const draft = await aDraft();
    const goods = await prisma.taxClass.create({ data: { key: "goods", name: "Goods" } });
    const zone = await prisma.taxZone.create({
      data: { key: "everywhere", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: goods.id,
        taxZoneId: zone.id,
        name: "VAT",
        components: [{ key: "vat", label: "VAT", percent: 10 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/free-lines`,
      headers: draft.headers,
      payload: {
        kind: "SERVICE",
        title: "Very much work",
        reason: "asked for",
        unitPriceCents: 1_000_000_000,
        quantity: 1,
        taxClassKey: "goods",
      },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(1);
  });

  it("an override that would pass it is 422 and the line keeps its price", async () => {
    const draft = await aDraft();
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: draft.id } });
    await prisma.orderLine.update({ where: { id: line.id }, data: { quantity: 30 } });
    const res = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/lines/${line.id}/price`,
      headers: draft.headers,
      payload: { unitPriceCents: 1_000_000_000, reason: "a mistake" },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    const after = await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(after).toMatchObject({ overriddenUnitPriceCents: null, overrideBy: null });
  });
});

describe("POST /admin/orders/drafts — a draft created over the ceiling", () => {
  it("is refused at once, and no order is written", async () => {
    const first = await makeProduct("desk-new-1", 1_200_000_000);
    const second = await makeProduct("desk-new-2", 1_200_000_000);
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: desk },
      payload: {
        userId: customerId,
        lines: [{ productEntryId: first.id }, { productEntryId: second.id }],
      },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    expect(await prisma.order.count()).toBe(0);
  });
});
