import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";
import { makeCoupon } from "../helpers/coupons.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { defineOrderEffectForTest } =
  await import("../../src/services/order/workflow/effect-registry.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/** Round 2 of the order desk's drafts (F-511, F-513, F-514, F-515). */
describe("the order desk's drafts — round 2", () => {
  let app: FastifyInstance;
  let cookie: string;
  let customerId: string;
  let methodId: string;
  let slugs = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  async function sale(values: Record<string, unknown> = {}) {
    await prisma.contentType.update({
      where: { key: "product" },
      data: {
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE", ...values } } },
      },
    });
    await bustSaleRules();
  }

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    await prisma.country.create({ data: { code: "IT", name: "Italy" } });
    const zone = await prisma.shippingZone.create({
      data: { name: "Italy", countryCodes: ["IT"] },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: "courier",
        title: "Courier",
        deliveryType: "HOME_DELIVERY",
        enabled: true,
        requiresAddress: true,
      },
    });
    methodId = method.id;
    await prisma.shippingRate.create({
      data: { zoneId: zone.id, methodId, amountMinor: 1500, currencyCode: "EUR" },
    });
    await bustCurrencyCache();
    await sale();
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    customerId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
  });

  const read = (id: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      include: { lines: { orderBy: { unitPriceCents: "asc" } }, coupons: true },
    });

  async function send(method: string, id: string, path: string, payload?: object) {
    return app.inject({
      method: method as "GET",
      url: `/admin/orders/drafts/${id}${path}`,
      headers: { cookie, "if-match": String((await read(id)).version) },
      ...(payload ? { payload } : {}),
    });
  }
  const ok = (res: { statusCode: number; body: string }, status = 200) =>
    expect([res.statusCode, res.body]).toEqual([status, res.body]);
  const refusal = (res: { statusCode: number; json: () => { error?: { key?: string } } }) => [
    res.statusCode,
    res.json().error?.key,
  ];

  async function piece(priceCents: number, kind = "SERVICE"): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(slugs += 1)}`;
    const data = { price_cents: priceCents, availability: "in_stock", product_kind: kind };
    return (
      await prisma.entry.create({
        data: { contentTypeId: type.id, title: slug, slug, status: "PUBLISHED", data },
      })
    ).id;
  }

  async function open(ids: string[]): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie },
      payload: { userId: customerId, lines: ids.map((productEntryId) => ({ productEntryId })) },
    });
    ok(res, 201);
    return res.json().order.id as string;
  }
  const finalise = (id: string) =>
    send("POST", id, "/finalise", { consent: { channel: "phone", docVersion: "1.0" } });
  const ADDRESS = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };

  it("🔴 F-511: a refused move leaves the draft with no number", async () => {
    defineOrderEffectForTest({
      key: "guard.always_refuse",
      kind: "guard",
      description: "Refuses, with a reason.",
      run: () => Promise.resolve({ ok: false, reasonKey: "order.transition_refused" }),
    });
    await prisma.orderTransition.update({
      where: { key: "finalise_draft" },
      data: { guardKeys: ["guard.always_refuse"] },
    });
    bustWorkflowCache();
    const id = await open([await piece(10000)]);
    const before = await read(id);

    expect((await finalise(id)).statusCode).toBe(422);

    const after = await read(id);
    expect(after.stateKey).toBe("draft");
    expect(after.orderNumber, "a refused move burned a number").toBe(before.orderNumber);
    expect(after.createdByAdminId).toBe(before.createdByAdminId);
    expect(after.version).toBe(before.version);
  });

  it("🔴 F-513: a read does not fail on a shipping choice that no longer prices", async () => {
    const id = await open([await piece(10000, "PHYSICAL")]);
    ok(await send("PUT", id, "/address", { address: ADDRESS }));
    ok(await send("PUT", id, "/shipping", { shippingMethodId: methodId }));
    await prisma.shippingMethod.update({ where: { id: methodId }, data: { enabled: false } });

    const res = await send("GET", id, "");
    ok(res);
    const body = res.json();
    expect(body.order.id).toBe(id);
    expect(body.problems).toHaveLength(1);
    expect(body.problems[0].message).not.toBe("");

    // The page still knows the version, and the choice can be put right.
    ok(await send("PUT", id, "/shipping", { shippingMethodId: null }));
    const healed = await send("GET", id, "");
    ok(healed);
    expect(healed.json().problems).toEqual([]);
  });

  it("🔴 F-514: a customer of a price group is quoted the group's price at creation", async () => {
    const entryId = await piece(10000);
    const group = await prisma.customerGroup.create({
      data: { key: "staff", name: "Staff", sortOrder: 10 },
    });
    const list = await prisma.priceList.create({
      data: {
        key: "staff-eur",
        name: "Staff",
        currencyCode: "EUR",
        groupId: group.id,
        priority: 20,
      },
    });
    await prisma.entryPrice.create({
      data: { entryId, currencyCode: "EUR", priceListId: list.id, amountMinor: 7000 },
    });
    await prisma.userCustomerGroup.create({ data: { userId: customerId, groupId: group.id } });

    const id = await open([entryId]);
    const created = await read(id);
    expect(created.lines[0]!.unitPriceCents).toBe(7000);
    // And the next read agrees: no phone quote between the two is wrong.
    ok(await send("GET", id, ""));
    expect((await read(id)).totalCents).toBe(created.totalCents);
  });

  it("🔴 F-515: a draft records its author at creation, and the list finds it by createdBy", async () => {
    const id = await open([await piece(10000)]);
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: "desk@x.com" } });
    expect((await read(id)).createdByAdminId).toBe(admin.id);

    const list = await app.inject({
      method: "GET",
      url: `/admin/orders?status=draft&createdBy=${admin.id}`,
      headers: { cookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    const rows = list.json().orders as { id: string; expiresAt: string | null }[];
    expect(rows.map((row) => row.id)).toEqual([id]);
    expect(rows[0]!.expiresAt).not.toBeNull();

    // Finalising does not take the author away from the one who opened it.
    ok(await finalise(id));
    expect((await read(id)).createdByAdminId).toBe(admin.id);
  });
});
