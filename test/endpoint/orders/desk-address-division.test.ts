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
 * PUT /admin/orders/drafts/{id}/address — F-499: the desk address takes a place.
 *
 * The address typed at the desk had no `divisionId`, so a shipping zone made of divisions could not
 * match there. It is accepted now and stored with the address.
 */
let app: FastifyInstance;
let desk: string;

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
});

describe("PUT /admin/orders/drafts/{id}/address — F-499: a place beside the free text", () => {
  it("🔴 S1 200 — a `divisionId` is accepted and kept on the draft's address", async () => {
    const customer = await prisma.user.create({ data: { email: "buyer@example.test" } });
    const product = await makeProduct("desk-div", 10_000);
    const created = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: desk },
      payload: { userId: customer.id, lines: [{ productEntryId: product.id }] },
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    const draft = created.json().order as { id: string };
    const { version } = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });

    const res = await app.inject({
      method: "PUT",
      url: `/admin/orders/drafts/${draft.id}/address`,
      headers: { cookie: desk, "if-match": String(version) },
      payload: {
        address: {
          address1: "Via Roma 1",
          city: "Rome",
          zip: "00100",
          countryCode: "IT",
          divisionId: "div-rome",
        },
      },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const stored = (await prisma.order.findUniqueOrThrow({ where: { id: draft.id } })).shipTo as {
      divisionId?: string;
    } | null;
    expect(stored?.divisionId).toBe("div-rome");
  });
});
