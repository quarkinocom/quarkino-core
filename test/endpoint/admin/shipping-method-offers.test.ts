import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");

/**
 * #222: a row of the methods list says whether the method can be offered, where
 * and from what price, so the panel can draw "price from … in N zones", "no
 * price" and "never offered".
 *
 * It is held to the quote it describes: a method the row calls not offerable is
 * absent from `GET /shipping/offers`, and one it calls offerable is there.
 */
let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await prisma.currency.createMany({
    data: [
      { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
      { code: "USD", name: "Dollar", symbol: "$", minorUnit: 2 },
      { code: "GBP", name: "Pound", symbol: "£", minorUnit: 2 },
    ],
  });
  await prisma.exchangeRate.create({
    data: { base: "USD", quote: "EUR", rate: "0.9", source: "MANUAL", effectiveAt: new Date(0) },
  });
  await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION", config: {} },
  });
  await bustCurrencyCache();
  await bustSaleRules();
  cookie = (await asAdmin(app, ["shipping:manage"])).cookie;
});

const zone = (name: string, data: Partial<Prisma.ShippingZoneCreateInput> = {}) =>
  prisma.shippingZone.create({ data: { name, countryCodes: ["IT"], ...data } });
const method = (key: string, data: Partial<Prisma.ShippingMethodCreateInput> = {}) =>
  prisma.shippingMethod.create({
    data: { key, title: key, deliveryType: "HOME_DELIVERY", ...data },
  });
const rate = (methodId: string, zoneId: string, amountMinor: number, currencyCode = "EUR") =>
  prisma.shippingRate.create({ data: { methodId, zoneId, amountMinor, currencyCode } });

interface Row {
  key: string;
  offerable: boolean;
  notOfferedReason: string | null;
  pricedBy: string | null;
  rateCount: number;
  zoneCount: number;
  priceFrom: { currencyCode: string; amountMinor: number }[];
}
async function rows(): Promise<Map<string, Row>> {
  const res = await app.inject({
    method: "GET",
    url: "/admin/shipping/methods",
    headers: { cookie },
  });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return new Map((res.json().methods as Row[]).map((row) => [row.key, row]));
}
async function offeredInItaly(): Promise<string[]> {
  const res = await app.inject({ method: "GET", url: "/shipping/offers?country=IT" });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  const { offers, pickup } = res.json() as Record<string, { methodKey: string }[]>;
  return [...offers!, ...pickup!].map((offer) => offer.methodKey).sort();
}

describe("GET /admin/shipping/methods — #222: where a method is offered, and from what price", () => {
  it("🔴 S7 — zones, rates, the lowest price per currency, and why a method is never offered", async () => {
    const north = await zone("North");
    const south = await zone("South");
    const nowhere = await zone("Nowhere", { countryCodes: [] });

    const courier = await method("courier");
    await rate(courier.id, north.id, 900);
    await rate(courier.id, south.id, 700);
    // A zone nothing matches prices nobody, whatever its rate.
    await rate(courier.id, nowhere.id, 1);

    const dollars = await method("dollars");
    await rate(dollars.id, north.id, 500, "USD");
    await rate(dollars.id, south.id, 800);

    // Pounds have no rate to the shop's currency: not a price it can quote.
    const pounds = await method("pounds");
    await rate(pounds.id, north.id, 100, "GBP");

    await method("unpriced");
    await method("by-rules", { rules: [{ type: "flat", config: { amountMinor: 300 } }] });
    await method("counter", { deliveryType: "PRIVATE_PICKUP" });
    await method("off", { enabled: false });
    await method("old-rule", { rules: [{ type: "no_such_rule", config: {} }] });

    const found = await rows();
    expect(found.get("courier")).toMatchObject({
      offerable: true,
      notOfferedReason: null,
      pricedBy: "zones",
      rateCount: 3,
      zoneCount: 2,
      priceFrom: [{ currencyCode: "EUR", amountMinor: 700 }],
    });
    // One minimum per currency, never one across them.
    expect(found.get("dollars")!.priceFrom).toEqual([
      { currencyCode: "EUR", amountMinor: 800 },
      { currencyCode: "USD", amountMinor: 500 },
    ]);
    expect(found.get("pounds")).toMatchObject({
      offerable: false,
      notOfferedReason: "no_price",
      pricedBy: null,
      rateCount: 1,
      zoneCount: 0,
      priceFrom: [],
    });
    expect(found.get("unpriced")).toMatchObject({ notOfferedReason: "no_price", rateCount: 0 });
    expect(found.get("by-rules")).toMatchObject({
      offerable: true,
      pricedBy: "rules",
      zoneCount: 2,
      priceFrom: [],
    });
    expect(found.get("counter")).toMatchObject({ offerable: true, pricedBy: "free", zoneCount: 0 });
    expect(found.get("off")!.notOfferedReason).toBe("disabled");
    expect(found.get("old-rule")!.notOfferedReason).toBe("unknown_rule");

    // The list and the storefront are one rule.
    const offerable = [...found.values()].filter((row) => row.offerable).map((row) => row.key);
    expect(await offeredInItaly()).toEqual(offerable.sort());
  });

  it("🔴 S8 — the shop's own switches, and no zone at all", async () => {
    const courier = await method("courier", {
      rules: [{ type: "flat", config: { amountMinor: 300 } }],
    });
    const other = await method("other", { rules: courier.rules as Prisma.InputJsonValue });
    expect((await rows()).get("courier")!.notOfferedReason).toBe("no_zone");
    expect(await offeredInItaly()).toEqual([]);

    await zone("Italy");
    const sale = async (values: Record<string, unknown>) => {
      await prisma.contentType.update({
        where: { key: "product" },
        data: { config: { sale: { enabled: true, values } } as Prisma.InputJsonValue },
      });
      await bustSaleRules();
    };
    await sale({ shipping_allowed_methods: [other.id] });
    expect((await rows()).get("courier")!.notOfferedReason).toBe("not_allowed");
    expect((await rows()).get("other")!.offerable).toBe(true);
    expect(await offeredInItaly()).toEqual(["other"]);

    await sale({ shipping_active: false });
    expect((await rows()).get("other")!.notOfferedReason).toBe("shipping_inactive");
    expect(await offeredInItaly()).toEqual([]);
  });
});
