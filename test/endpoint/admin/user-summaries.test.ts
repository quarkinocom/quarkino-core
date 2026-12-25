import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import { asAdmin, asAdminWithCapability, asOperatorIn, asUser } from "../../helpers/actors.js";

/**
 * What the modules say about a person beside their account (#222): `summaries`
 * on `GET /admin/users` and `GET /admin/users/{id}`.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: ["commerce", "content", "payments", "wallet"] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

let sequence = 0;
const paid = new Date("2026-03-10T10:00:00Z");
const order = (userId: string, over: Record<string, unknown> = {}) =>
  prisma.order.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `O-${(sequence += 1)}`,
      email: "a@x.com",
      userId,
      currency: "EUR",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      paidAt: paid,
      ...over,
    } as never,
  });

type Summaries = Record<string, unknown>;
async function read(headers: Record<string, string | undefined>, id: string) {
  const [list, page] = await Promise.all(
    [`/admin/users?ids=${id}`, `/admin/users/${id}`].map((url) =>
      app.inject({ method: "GET", url, headers }),
    ),
  );
  expect([list!.statusCode, page!.statusCode], page!.body).toEqual([200, 200]);
  return {
    list: (list!.json() as { users: { summaries: Summaries }[] }).users[0]!.summaries,
    page: (page!.json() as { summaries: Summaries }).summaries,
  };
}

describe("a person's orders and wallet beside their account (#222)", () => {
  it("🔴 counts every order, and answers what was spent once per currency", async () => {
    const { cookie } = await asAdmin(app);
    const person = await asUser(app);
    await order(person.id);
    await order(person.id, { totalCents: 500, refundedCents: 200, paidAt: new Date("2026-04-01") });
    await order(person.id, { currency: "USD", totalCents: 7000 });
    await order(person.id, { paidAt: null });
    await order(person.id, { cancelledAt: paid });
    await order((await asUser(app)).id, { totalCents: 99_999 });

    const { list, page } = await read({ cookie }, person.id);
    expect(list["commerce.orders"]).toEqual({ count: 5 });
    expect(page["commerce.orders"]).toEqual({
      count: 5,
      lastPaidAt: "2026-04-01T00:00:00.000Z",
      spend: [
        { currency: "EUR", orders: 2, totalMinor: 1500, refundedMinor: 200 },
        { currency: "USD", orders: 1, totalMinor: 7000, refundedMinor: 0 },
      ],
    });
    // The figure and the page it opens.
    const orders = await app.inject({
      method: "GET",
      url: `/admin/orders?ownerId=${person.id}`,
      headers: { cookie },
    });
    expect(orders.json().total).toBe(5);
  });

  it("adds a person's wallets up within a currency, on their page only", async () => {
    const { cookie } = await asAdmin(app);
    const person = await asUser(app);
    for (const [code, minorUnit] of [
      ["EUR", 2],
      ["USD", 2],
    ] as const) {
      await prisma.currency.upsert({
        where: { code },
        create: { code, name: code, symbol: code, minorUnit },
        update: {},
      });
    }
    const wallet = (code: string, currencyCode: string, balanceMinor: number) =>
      prisma.wallet.create({
        data: { ownerUserId: person.id, code, title: code, currencyCode, balanceMinor },
      });
    await wallet("main", "EUR", 100);
    await wallet("gifts", "EUR", 25);
    await wallet("dollars", "USD", 9);
    const { list, page } = await read({ cookie }, person.id);
    expect(page["wallet.balances"]).toEqual({
      balances: [
        { currency: "EUR", balanceMinor: 125 },
        { currency: "USD", balanceMinor: 9 },
      ],
    });
    expect(list).not.toHaveProperty("wallet.balances");
  });

  it("🔒 reading accounts is not reading orders", async () => {
    const person = await asUser(app);
    await order(person.id);
    const reader = await asAdminWithCapability(app, ["users:manage"]);
    const { list, page } = await read({ cookie: reader.cookie }, person.id);
    expect(list).not.toHaveProperty("commerce.orders");
    expect(page).not.toHaveProperty("commerce.orders");
  });

  it("🔒 an operator of one organisation is told of the orders there", async () => {
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const person = await asUser(app);
    await order(person.id);
    await order(person.id, {
      organizationId: other.id,
      totalCents: 40,
      customerActedAt: new Date(),
    });
    const operator = await asOperatorIn(app, other, ["users:manage", "orders:manage"]);
    // Its people have a door of their own; the accounts are the instance's.
    const get = async (url: string) => {
      const res = await app.inject({ method: "GET", url, headers: operator.headers });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const { people } = await get("/admin/people/");
    const listed = people.find((one: { id: string }) => one.id === person.id);
    expect(listed.summaries["commerce.orders"]).toEqual({ count: 1 });
    const { person: page } = await get(`/admin/people/${person.id}`);
    expect(page.summaries["commerce.orders"]).toMatchObject({
      count: 1,
      spend: [{ totalMinor: 40 }],
    });
  });
});
