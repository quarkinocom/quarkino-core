import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { addTestShippingProvider, removeTestShippingProvider } =
  await import("../../../src/services/shipping/carriers/registry.js");
const { defineShippingProvider } =
  await import("../../../src/services/shipping/carriers/define.js");
import type { ShippingProvider } from "../../../src/services/shipping/carriers/types.js";

const noop = () => Promise.resolve([]);
const declared: ShippingProvider = {
  key: "declared_carrier",
  labelKey: "shipping.provider.manual",
  credentialFields: [],
  configFields: [
    {
      name: "accountNumber",
      labelKey: "shipping.provider.manual",
      type: "string",
      required: true,
      pattern: /^\d{6}$/,
      patternMessageKey: "validation.pattern",
    },
    {
      name: "serviceLevel",
      labelKey: "shipping.provider.manual",
      type: "string",
      required: false,
      options: ["standard", "express"],
    },
    {
      name: "maxParcels",
      labelKey: "shipping.provider.manual",
      type: "number",
      required: false,
      min: 1,
      max: 10,
    },
    {
      name: "handlingFeeMinor",
      labelKey: "shipping.provider.manual",
      type: "number",
      required: false,
      default: 0,
      currencyKey: "feeCurrency",
    },
    {
      name: "feeCurrency",
      labelKey: "shipping.provider.manual",
      type: "string",
      required: false,
      default: "EUR",
    },
    {
      name: "senderAddress",
      labelKey: "shipping.provider.manual",
      type: "string",
      required: false,
      multiline: true,
    },
  ],
  quote: noop,
  createShipment: () =>
    Promise.resolve({
      trackingCode: null,
      trackingUrl: null,
      labelUrl: null,
      costMinor: null,
      currencyCode: null,
      status: "pending",
    }),
  track: noop,
  cancel: () => Promise.resolve(),
};

let app: FastifyInstance;
beforeAll(async () => {
  addTestShippingProvider(declared);
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  removeTestShippingProvider("declared_carrier");
  await app.close();
});
beforeEach(async () => resetDatabase());

const create = (cookie: string, settings: Record<string, unknown>, key = "dc") =>
  app.inject({
    method: "POST",
    url: "/admin/shipping/carriers",
    headers: { cookie },
    payload: { key, name: "Declared", providerKey: "declared_carrier", settings },
  });

describe("GET /admin/shipping/descriptors — #145: the settings a carrier provider takes", () => {
  it("🔴 F-145.2: a provider's configFields are described in the shape of the notification providers'", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/shipping/descriptors",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    const providers = res.json().carrierProviders as {
      key: string;
      configFields: Record<string, unknown>[] | null;
    }[];
    // `manual` declares nothing, so its settings stay free-form (#906): null, not [].
    expect(providers.find((p) => p.key === "manual")!.configFields).toBeNull();
    expect(providers.find((p) => p.key === "declared_carrier")!.configFields).toEqual([
      {
        name: "accountNumber",
        labelKey: "shipping.provider.manual",
        type: "string",
        kind: "text",
        required: true,
        pattern: "^\\d{6}$",
        patternMessageKey: "validation.pattern",
      },
      expect.objectContaining({
        name: "serviceLevel",
        kind: "select",
        options: ["standard", "express"],
      }),
      expect.objectContaining({ name: "maxParcels", kind: "number", min: 1, max: 10 }),
      // What to start with, what is money, what has several lines (#222).
      expect.objectContaining({
        name: "handlingFeeMinor",
        default: 0,
        currencyKey: "feeCurrency",
      }),
      expect.objectContaining({ name: "feeCurrency", default: "EUR" }),
      expect.objectContaining({ name: "senderAddress", kind: "text", multiline: true }),
    ]);
  });
});

describe("GET /admin/shipping/descriptors — #145: the lists the rules refer to", () => {
  const read = async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/shipping/descriptors",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };

  it("🔴 F-145.3: product kinds and time zones are listed, and the rules point at them", async () => {
    const body = await read();
    expect(body.lists.productKinds.map((kind: { value: string }) => kind.value)).toEqual(
      expect.arrayContaining(["PHYSICAL", "DIGITAL", "SERVICE"]),
    );
    // The same names the rule compares a line's kind with.
    expect(body.lists.timeZones).toEqual(
      expect.arrayContaining(["UTC", "Europe/Rome", "Asia/Tehran"]),
    );
    expect(new Set(body.lists.timeZones).size).toBe(body.lists.timeZones.length);
    for (const zone of body.lists.timeZones) {
      expect(() => new Intl.DateTimeFormat("en", { timeZone: zone }), zone).not.toThrow();
    }
    const field = (type: string, key: string) =>
      body.ruleTypes
        .find((r: { type: string }) => r.type === type)
        .fields.find((f: { key: string }) => f.key === key);
    expect(field("product_kind", "kinds").list).toBe("productKinds");
    expect(field("category_allow", "collections").list).toBe("entries");
    expect(field("category_deny", "collections").list).toBe("entries");
  });

  it("🔴 F-145.4: an amount says it is in the order's currency", async () => {
    const body = await read();
    const field = (type: string, key: string) =>
      body.ruleTypes
        .find((r: { type: string }) => r.type === type)
        .fields.find((f: { key: string }) => f.key === key);
    for (const [type, key] of [
      ["free_over_threshold", "thresholdMinor"],
      ["order_value_range", "minMinor"],
      ["order_value_range", "maxMinor"],
    ] as const) {
      expect(field(type, key), `${type}.${key}`).toMatchObject({
        unit: "minor",
        currency: "order",
      });
    }
    expect(field("weight_range", "minGrams")?.currency ?? null).toBeNull();
  });

  it("F-145.3/4: the schema says which list supplies each value, and in which currency", async () => {
    const admin = await asAdmin(app);
    const doc = (
      await app.inject({ method: "GET", url: "/docs/json", headers: { cookie: admin.cookie } })
    ).json();
    const text = JSON.stringify(doc);
    expect(text).toMatch(/lists\.productKinds/);
    expect(text).toMatch(/lists\.timeZones/);
    expect(text).toMatch(/ORDER's currency/);
    expect(text).toMatch(/not the curated collections|which are not the curated collections/);
  });
});

describe("POST/PATCH /admin/shipping/carriers — #145: settings are held to the declaration", () => {
  it("🔴 F-145.2: settings that fit are saved; a key, a value or a format that does not is a 422 by field", async () => {
    const admin = await asAdmin(app);
    const ok = await create(admin.cookie, { accountNumber: "123456", maxParcels: 3 });
    expect(ok.statusCode, ok.body).toBe(201);

    const bad = await create(
      admin.cookie,
      { accountNumber: "12", serviceLevel: "overnight", maxParcels: 11, typo: true },
      "dc2",
    );
    expect(bad.statusCode, bad.body).toBe(422);
    expect(Object.keys(bad.json().error.details.fields).sort()).toEqual([
      "settings.accountNumber",
      "settings.maxParcels",
      "settings.serviceLevel",
      "settings.typo",
    ]);

    const missing = await create(admin.cookie, { maxParcels: 2 }, "dc3");
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.details.fields).toHaveProperty("settings.accountNumber");
  });

  it("F-145.2: an edit is checked against the carrier's stored provider", async () => {
    const admin = await asAdmin(app);
    const created = await create(admin.cookie, { accountNumber: "123456" });
    const id = (created.json().carrier?.id ?? created.json().id) as string;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/shipping/carriers/${id}`,
      headers: { cookie: admin.cookie },
      payload: { settings: { accountNumber: "abc" } },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("settings.accountNumber");
  });

  it("🔴 #172: a key stored before its provider declared settings does not lock the carrier out", async () => {
    const admin = await asAdmin(app);
    const created = await create(admin.cookie, { accountNumber: "123456" });
    const id = (created.json().carrier?.id ?? created.json().id) as string;
    // Saved when the provider declared nothing, so the allow-list never saw it.
    await prisma.shippingCarrier.update({
      where: { id },
      data: { settings: { accountNumber: "123456", legacyMode: "v1" } },
    });
    const patch = (settings: Record<string, unknown>) =>
      app.inject({
        method: "PATCH",
        url: `/admin/shipping/carriers/${id}`,
        headers: { cookie: admin.cookie },
        payload: { settings },
      });

    // A form sends back what it read, with the one field it changed.
    const echoed = await patch({ accountNumber: "654321", legacyMode: "v1" });
    expect(echoed.statusCode, echoed.body).toBe(200);
    const row = await prisma.shippingCarrier.findUniqueOrThrow({ where: { id } });
    // Nothing reads an undeclared key, so the save that met it lets it go.
    expect(row.settings).toEqual({ accountNumber: "654321" });

    // A key the carrier never held is still a typo.
    const typo = await patch({ accountNumber: "654321", typo: true });
    expect(typo.statusCode).toBe(422);
    expect(Object.keys(typo.json().error.details.fields)).toEqual(["settings.typo"]);
  });

  it("F-145.2: a provider that declares nothing keeps its open settings", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/shipping/carriers",
      headers: { cookie: admin.cookie },
      payload: { key: "free", name: "Free-form", providerKey: "manual", settings: {} },
    });
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe("defineShippingProvider — #145: the declaration is held to the shape rules", () => {
  it("refuses a pattern with no words for it, a range on text and a setting declared twice", () => {
    const field = { labelKey: "x", required: false } as const;
    expect(() =>
      defineShippingProvider({
        ...declared,
        configFields: [{ ...field, name: "a", type: "string", pattern: /^a$/ }],
      }),
    ).toThrow(/patternMessageKey/);
    expect(() =>
      defineShippingProvider({
        ...declared,
        configFields: [{ ...field, name: "a", type: "string", min: 1 }],
      }),
    ).toThrow(/range/);
    expect(() =>
      defineShippingProvider({
        ...declared,
        configFields: [
          { ...field, name: "a", type: "string" },
          { ...field, name: "a", type: "string" },
        ],
      }),
    ).toThrow(/twice/);
  });
});
