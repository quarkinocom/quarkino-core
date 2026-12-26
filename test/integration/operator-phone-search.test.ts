import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdmin, asOperatorIn } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { seedShop } = await import("../endpoint/checkout/_fixtures.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { AUTH_SETTINGS_GROUP, AUTH_DEFAULT_CALLING_CODE_KEY } =
  await import("../../src/services/settings/auth-settings.js");

/**
 * An operator types a number as people say it; the shop keeps it as `+98912…`.
 * Every search that looks at a phone finds it either way, and by a part of it.
 */

const PHONE = "+989121234567";
/** One number, five ways, and two parts of it. */
const TYPED = [
  PHONE,
  "0912 123 4567",
  "9121234567",
  "۰۹۱۲۱۲۳۴۵۶۷",
  "0098 912-123-4567",
  "4567",
  "۴۵۶۷",
];

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());

let root: Record<string, string>;
let shop: Record<string, string>;
let person: { id: string };
let orderId: string;
let conversationId: string;

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedShop();
  await setFeature("helpdesk_tickets", true);
  await prisma.setting.create({
    data: {
      key: AUTH_DEFAULT_CALLING_CODE_KEY,
      group: AUTH_SETTINGS_GROUP,
      label: "x",
      type: "TEXT",
      value: "98",
    },
  });
  const org = await prisma.organization.create({ data: { key: "phones", name: "Phones" } });
  root = { cookie: (await asAdmin(app)).cookie! };
  shop = (await asOperatorIn(app, org, ["order_desk:manage", "orders:manage", "users:manage"]))
    .headers;
  person = await prisma.user.create({ data: { phone: PHONE, firstName: "Sara" } });
  await prisma.user.create({ data: { phone: "+989350000000", firstName: "Other" } });
  const place = (over: Record<string, unknown>) =>
    createOrder({
      organizationId: org.id,
      userId: null,
      email: null,
      subtotalCents: 1000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", reference: "REF", unitPriceCents: 1000 }],
      ...over,
    } as never);
  const theirs = await place({ userId: person.id, phone: PHONE, placedByOwner: true });
  orderId = theirs.id;
  await place({ phone: "+989350000000" });
  // A conversation keeps the number as its form was filled in.
  const talk = (requesterPhone: string) =>
    prisma.helpdeskConversation.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        channel: "portal",
        requesterEmail: "caller@example.test",
        requesterPhone,
      },
    });
  conversationId = (await talk("09121234567")).id;
  await talk("+989350000000");
});

const read = async (url: string, headers: Record<string, string>) => {
  const res = await app.inject({ method: "GET", url, headers });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};
const hits = async (q: string, headers: Record<string, string>, provider: string) =>
  (
    (await read(`/admin/search?q=${encodeURIComponent(q)}`, headers)).groups as {
      provider: string;
      hits: { id: string }[];
    }[]
  )
    .find((group) => group.provider === provider)
    ?.hits.map((hit) => hit.id) ?? [];

describe("🔴 a phone is found however the operator types it", () => {
  it.each(TYPED)("%s", async (typed) => {
    const q = encodeURIComponent(typed);
    const ids = (rows: { id?: string; userId?: string }[]) => rows.map((r) => r.userId ?? r.id);
    const desk = `/admin/orders/drafts/lookup/customers?q=${q}`;
    expect.soft(ids((await read(desk, root)).customers), "desk, instance").toEqual([person.id]);
    expect.soft(ids((await read(desk, shop)).customers), "desk, organisation").toEqual([person.id]);
    expect.soft(ids((await read(`/admin/users?q=${q}`, root)).users), "users").toEqual([person.id]);
    expect
      .soft(ids((await read(`/admin/people?q=${q}`, shop)).people), "people")
      .toEqual([person.id]);
    expect
      .soft(ids((await read(`/admin/orders/?q=${q}`, shop)).orders), "orders")
      .toEqual([orderId]);
    expect.soft(await hits(typed, root, "users"), "search, users").toEqual([person.id]);
    expect.soft(await hits(typed, shop, "orders"), "search, orders").toEqual([orderId]);
    expect
      .soft(await hits(typed, root, "helpdesk_conversations"), "helpdesk")
      .toEqual([conversationId]);
  });
});
