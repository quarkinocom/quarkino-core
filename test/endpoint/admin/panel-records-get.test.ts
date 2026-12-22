import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

const MISSING_ID = "clzz00000000000000000000";
const get = (url: string, cookie?: string) =>
  app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

async function aCurrency() {
  await prisma.currency.upsert({
    where: { code: "EUR" },
    update: {},
    create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
}

describe("GET /admin/campaigns/{id} — #129: one campaign, as the list shows it", () => {
  it("🔴 #129: answers the item the list answers, so a link to one sale opens", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const made = await app.inject({
      method: "POST",
      url: "/admin/campaigns",
      headers: { cookie: admin.cookie },
      payload: { key: "summer", name: "Summer", discountKind: "PERCENT", value: 1500 },
    });
    const id = made.json().campaign.id as string;
    const one = await get(`/admin/campaigns/${id}`, admin.cookie);
    expect(one.statusCode).toBe(200);
    const listed = (await get("/admin/campaigns", admin.cookie)).json().campaigns[0];
    expect(one.json()).toEqual({ campaign: listed });
    expect(one.json().campaign).toMatchObject({ key: "summer", percent: 15, active: true });
  });

  it("404 for an id that is not a campaign, 403 for who may not list, 401 without a cookie", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    expectError(await get(`/admin/campaigns/${MISSING_ID}`, admin.cookie), 404);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get(`/admin/campaigns/${MISSING_ID}`, other.cookie), 403);
    expectError(await get(`/admin/campaigns/${MISSING_ID}`), 401);
  });
});

describe("GET /admin/commerce/groups/{id} — #129: one customer group", () => {
  it("🔴 #129: answers the list's item, with the member count", async () => {
    const admin = await asAdmin(app);
    const group = await prisma.customerGroup.create({
      data: { key: "wholesale", name: "Wholesale" },
    });
    const buyer = await prisma.user.create({ data: { email: "b@x.test", role: "CUSTOMER" } });
    await prisma.userCustomerGroup.create({ data: { userId: buyer.id, groupId: group.id } });
    const one = await get(`/admin/commerce/groups/${group.id}`, admin.cookie);
    expect(one.statusCode).toBe(200);
    const listed = (await get("/admin/commerce/groups", admin.cookie))
      .json()
      .groups.find((g: { id: string }) => g.id === group.id);
    expect(one.json()).toEqual({ group: listed });
    expect(one.json().group.memberCount).toBe(1);
  });

  it("404 for a missing id, 403 for who may not list groups, 401 without a cookie", async () => {
    const admin = await asAdmin(app);
    expectError(await get(`/admin/commerce/groups/${MISSING_ID}`, admin.cookie), 404);
    const other = await asAdminWithCapability(app, ["users:manage"]);
    expectError(await get(`/admin/commerce/groups/${MISSING_ID}`, other.cookie), 403);
    expectError(await get(`/admin/commerce/groups/${MISSING_ID}`), 401);
  });
});

describe("GET /admin/commerce/price-lists/{id} — #129: one price list", () => {
  it("🔴 #129: answers the list's item", async () => {
    await aCurrency();
    const admin = await asAdmin(app);
    const list = await prisma.priceList.create({
      data: { key: "wholesale-eur", name: "Wholesale (EUR)", currencyCode: "EUR", priority: 5 },
    });
    const one = await get(`/admin/commerce/price-lists/${list.id}`, admin.cookie);
    expect(one.statusCode).toBe(200);
    const listed = (await get("/admin/commerce/price-lists", admin.cookie)).json().priceLists[0];
    expect(one.json()).toEqual({ priceList: listed });
  });

  it("404 for a missing id, 403 for who may not list, 401 without a cookie", async () => {
    const admin = await asAdmin(app);
    expectError(await get(`/admin/commerce/price-lists/${MISSING_ID}`, admin.cookie), 404);
    const other = await asAdminWithCapability(app, ["users:manage"]);
    expectError(await get(`/admin/commerce/price-lists/${MISSING_ID}`, other.cookie), 403);
    expectError(await get(`/admin/commerce/price-lists/${MISSING_ID}`), 401);
  });
});
