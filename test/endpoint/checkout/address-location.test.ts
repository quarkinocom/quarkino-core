import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A map pin and a second phone on an address (#66), from the book to the order:
 * what the customer saves, what the checkout and the desk freeze, what the
 * operator reads, and the person's own export.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser, giveSystemRole } = await import("../../helpers/actors.js");
const { expectFieldValidationError } = await import("../../helpers/contract.js");
const { seedShop, setSetting, cartCookie, makeProduct } = await import("./_fixtures.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");

let app: FastifyInstance;
let shop: Awaited<ReturnType<typeof seedShop>>;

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
  shop = await seedShop();
  await setSetting("checkout_guest_enabled", true);
  await setSetting("auth_default_calling_code", "98");
  await bustCurrencyCache();
  await prisma.country.createMany({
    data: [{ code: "IT", name: "Italy", isEu: true }],
    skipDuplicates: true,
  });
});

const HOME = {
  firstName: "Sara",
  address1: "Via Roma 1",
  city: "Rome",
  zip: "00100",
  countryCode: "IT",
};
const PIN = { latitude: 35.699739, longitude: 51.338097 };
const call = (
  method: "GET" | "POST" | "PATCH" | "PUT",
  url: string,
  cookie: string,
  body?: object,
) => app.inject({ method, url, headers: { cookie }, ...(body ? { payload: body } : {}) });

describe("/me/addresses: a pin and a second phone (#66)", () => {
  it("L1 201: kept and read back, the number in E.164; without them all three are null", async () => {
    const me = await asUser(app);
    const res = await call("POST", "/me/addresses", me.cookie, {
      ...HOME,
      ...PIN,
      secondPhone: "021 8877 6655",
    });
    expect(res.statusCode, res.body).toBe(201);
    const saved = { ...PIN, secondPhone: "+982188776655" };
    expect(res.json().address).toMatchObject(saved);
    const row = await prisma.address.findFirstOrThrow({ where: { userId: me.id } });
    expect(row).toMatchObject(saved);

    const plain = await call("POST", "/me/addresses", me.cookie, HOME);
    expect(plain.json().address).toMatchObject({
      latitude: null,
      longitude: null,
      secondPhone: null,
    });
  });

  it("L2 refused: half a pin, a pin off the map, a number that is not one; nothing is written", async () => {
    const me = await asUser(app);
    const post = (extra: object) => call("POST", "/me/addresses", me.cookie, { ...HOME, ...extra });
    expect((await post({ latitude: 91, longitude: 0 })).statusCode).toBe(400);
    expect((await post({ latitude: 0, longitude: -180.5 })).statusCode).toBe(400);
    expectFieldValidationError(await post({ latitude: 35 }), "longitude");
    expectFieldValidationError(await post({ longitude: 51 }), "latitude");
    expectFieldValidationError(await post({ latitude: 35, longitude: null }), "longitude");
    expectFieldValidationError(await post({ secondPhone: "12" }), "secondPhone");
    expect(await prisma.address.count()).toBe(0);
    // The equator and Greenwich are places: zero is a value.
    expect((await post({ latitude: 0, longitude: 0 })).json().address).toMatchObject({
      latitude: 0,
      longitude: 0,
    });
  });

  it("L3 200: an edit sets, keeps and clears them, and the history names the fields without the values", async () => {
    const me = await asUser(app);
    const { address } = (await call("POST", "/me/addresses", me.cookie, HOME)).json();
    const edit = (body: object) => call("PATCH", `/me/addresses/${address.id}`, me.cookie, body);

    expect((await edit({ ...PIN, secondPhone: "+982188776655" })).json().address).toMatchObject(
      PIN,
    );
    expectFieldValidationError(await edit({ latitude: 36 }), "longitude");
    // A label is not a move, and neither is the same street sent back.
    const kept = await edit({ label: "Home", address1: HOME.address1 });
    expect(kept.json().address).toMatchObject({ ...PIN, secondPhone: "+982188776655" });
    const cleared = await edit({ latitude: null, longitude: null, secondPhone: null });
    expect(cleared.json().address).toMatchObject({
      latitude: null,
      longitude: null,
      secondPhone: null,
    });

    const records = await prisma.changeRecord.findMany({
      where: { targetId: address.id },
      include: { fields: true },
    });
    const written = JSON.stringify(records);
    expect(written).toContain("latitude");
    expect(written).toContain("secondPhone");
    expect(written).not.toContain("35.699739");
    expect(written).not.toContain("82188776655");
  });

  it("L4 200: an address that moves without a new pin loses the old one, and keeps its phone", async () => {
    const me = await asUser(app);
    const { address } = (
      await call("POST", "/me/addresses", me.cookie, {
        ...HOME,
        ...PIN,
        secondPhone: "+982188776655",
      })
    ).json();
    const edit = (body: object) => call("PATCH", `/me/addresses/${address.id}`, me.cookie, body);
    expect((await edit({ address1: "Via Milano 9" })).json().address).toMatchObject({
      latitude: null,
      longitude: null,
      secondPhone: "+982188776655",
    });
    const other = { latitude: 35.7, longitude: 51.4 };
    expect((await edit({ address1: "Via Torino 2", ...other })).json().address).toMatchObject(
      other,
    );
  });

  it("L5 the person's export has them", async () => {
    const me = await asUser(app);
    await call("POST", "/me/addresses", me.cookie, {
      ...HOME,
      ...PIN,
      secondPhone: "+982188776655",
    });
    const bundle = JSON.stringify(await buildExportBundle(me.id));
    expect(bundle).toContain("35.699739");
    expect(bundle).toContain("51.338097");
    expect(bundle).toContain("+982188776655");
  });
});

describe("the order keeps them (#66)", () => {
  const checkout = async (extra: object) => {
    const product = await makeProduct("mug", 1000);
    const cookie = cartCookie(await app.inject({ method: "GET", url: "/cart" }));
    await call("POST", "/cart/lines", cookie, { productId: product.id });
    return call("POST", "/checkout", cookie, {
      shippingMethodId: shop.homeMethodId,
      address: { ...HOME, ...extra },
      email: "buyer@example.com",
      consentAccepted: true,
    });
  };

  it("L6 201: the checkout's address is frozen with its pin and its second number", async () => {
    const res = await checkout({ ...PIN, secondPhone: "02188776655" });
    expect(res.statusCode, res.body).toBe(201);
    const order = await prisma.order.findFirstOrThrow({ select: { shipTo: true } });
    expect(order.shipTo).toMatchObject({ ...PIN, secondPhone: "+982188776655" });
  });

  it("L7 422: half a pin, or a number that is not one, places no order", async () => {
    expectFieldValidationError(await checkout({ latitude: 35 }), "longitude");
    expect(await prisma.order.count()).toBe(0);
  });

  it("L8 200: the desk takes them on a draft, offers them from the book, and reads them on the order", async () => {
    const operator = await prisma.user.create({
      data: { email: "desk@example.test", role: "ADMIN" },
    });
    await giveSystemRole(operator.id, "super_admin");
    const desk = `access_token=${app.jwt.sign({ userId: operator.id })}`;
    const customer = await prisma.user.create({ data: { email: "buyer@example.test" } });
    const extras = { ...PIN, secondPhone: "+982188776655" };
    await prisma.address.create({
      data: {
        userId: customer.id,
        address1: "Via Roma 1",
        city: "Rome",
        zip: "00100",
        countryCode: "IT",
        ...extras,
      },
    });
    for (const url of [
      `/admin/orders/drafts/lookup/customers/${customer.id}/addresses`,
      `/admin/users/${customer.id}/addresses`,
      `/admin/users/${customer.id}`,
    ]) {
      const read = await call("GET", url, desk);
      expect(read.statusCode, `${url} ${read.body}`).toBe(200);
      const body = read.json();
      expect((body.addresses ?? body.user.addresses)[0], url).toMatchObject(extras);
    }

    const product = await makeProduct("desk-pin", 10_000);
    const created = await call("POST", "/admin/orders/drafts", desk, {
      userId: customer.id,
      lines: [{ productEntryId: product.id }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json().order as { id: string };
    const put = async (address: object) => {
      const { version } = await prisma.order.findUniqueOrThrow({ where: { id } });
      return app.inject({
        method: "PUT",
        url: `/admin/orders/drafts/${id}/address`,
        headers: { cookie: desk, "if-match": String(version) },
        payload: { address },
      });
    };
    expectFieldValidationError(await put({ ...HOME, longitude: 51 }), "latitude");
    const res = await put({ ...HOME, ...PIN, secondPhone: "021-88776655" });
    expect(res.statusCode, res.body).toBe(200);
    const read = await call("GET", `/admin/orders/${id}`, desk);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().order.shipTo).toMatchObject(extras);
  });

  it("L9 200: a placed order's address is corrected with them", async () => {
    expect((await checkout({})).statusCode).toBe(201);
    const operator = await prisma.user.create({
      data: { email: "desk@example.test", role: "ADMIN" },
    });
    await giveSystemRole(operator.id, "super_admin");
    const desk = `access_token=${app.jwt.sign({ userId: operator.id })}`;
    const { id } = await prisma.order.findFirstOrThrow();
    const url = `/admin/orders/${id}/address`;
    expectFieldValidationError(
      await call("PUT", url, desk, { address: { ...HOME, secondPhone: "12" } }),
      "secondPhone",
    );
    const res = await call("PUT", url, desk, {
      address: { ...HOME, ...PIN, secondPhone: "02188776655" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const { shipTo } = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(shipTo).toMatchObject({ ...PIN, secondPhone: "+982188776655" });
  });
});
