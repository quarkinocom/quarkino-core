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
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { listRuleTypes, validateCouponRules } =
  await import("../../../src/services/coupon/registry.js");
const { keyExists } = await import("../../../src/i18n/message-catalog.js");

interface Setting {
  name: string;
  labelKey: string;
  kind: string;
  required: boolean;
  min?: number;
  max?: number;
  options?: string[];
  unit?: string;
  currency?: string;
  refersTo?: string;
  fields?: Setting[];
  atLeastOneOf?: string[];
}
interface RuleType {
  type: string;
  kind: string;
  labelKey: string;
  descriptionKey: string;
  legacy: boolean;
  atLeastOneOf: string[];
  increasing: [string, string][];
  settings: Setting[];
}

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

async function ruleTypes(cookie: string): Promise<RuleType[]> {
  const res = await app.inject({
    method: "GET",
    url: "/admin/coupons/rule-types",
    headers: { cookie },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as RuleType[];
}

describe("GET /admin/coupons/rule-types — #144: a descriptor of every rule type", () => {
  it("🔴 F-144.1: every registered rule type has a descriptor, named in both languages", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const items = await ruleTypes(admin.cookie);
    expect(items.map((item) => item.type).sort()).toEqual(listRuleTypes());
    const names = (setting: Setting): string[] => [
      setting.labelKey,
      ...(setting.fields ?? []).flatMap(names),
    ];
    for (const item of items) {
      for (const key of [
        item.labelKey,
        item.descriptionKey,
        ...item.settings.flatMap((setting) => names(setting)),
      ]) {
        for (const locale of ["en", "fa"]) {
          expect(keyExists(key, locale), `${key} in ${locale}`).toBe(true);
        }
      }
    }
  });

  it("F-144.1: the descriptor is the declaration the write is checked against", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    for (const item of await ruleTypes(admin.cookie)) {
      // Every required setting at a valid value, so only the one under test is wrong.
      const valid: Record<string, unknown> = {};
      for (const one of item.settings.filter((each) => each.required)) {
        if (one.kind === "number") valid[one.name] = one.min ?? 1;
        else if (one.kind === "list") valid[one.name] = ["x"];
        else if (one.kind === "text") valid[one.name] = "x";
      }
      const rule = (config: Record<string, unknown>) => [
        { type: item.type, config: { ...valid, ...config } },
      ];
      for (const setting of item.settings.filter((one) => one.kind === "number")) {
        if (setting.min !== undefined) {
          const message = validateCouponRules(rule({ [setting.name]: setting.min - 1 }));
          expect(message, `${item.type}.${setting.name} below its minimum`).toMatch(
            new RegExp(setting.name),
          );
        }
        if (setting.max !== undefined) {
          const message = validateCouponRules(rule({ [setting.name]: setting.max + 1 }));
          expect(message, `${item.type}.${setting.name} above its maximum`).toMatch(
            new RegExp(setting.name),
          );
        }
      }
      for (const setting of item.settings.filter((one) => one.required)) {
        expect(validateCouponRules([{ type: item.type, config: {} }])).toMatch(
          new RegExp(`${setting.name}|required`),
        );
      }
    }
  });

  it("S8 #172: what the settings owe each other is said, and it is what the write checks", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const items = await ruleTypes(admin.cookie);
    const sample = (setting: Setting): unknown =>
      setting.unit === "datetime"
        ? "2026-01-01T00:00:00.000Z"
        : setting.kind === "number"
          ? (setting.min ?? 1)
          : setting.kind === "list"
            ? ["x"]
            : (setting.options?.[0] ?? "x");
    const said: string[] = [];
    for (const item of items) {
      const refuses = (config: Record<string, unknown>) =>
        validateCouponRules([{ type: item.type, config }]);
      const optional = item.settings.filter((one) => !one.required);
      if (item.settings.length > 0 && optional.length === item.settings.length) {
        // With nothing required, an empty config is refused exactly when a group is named.
        expect(refuses({}) !== null, `${item.type} {}`).toBe(item.atLeastOneOf.length > 0);
      }
      for (const one of optional) {
        if (item.atLeastOneOf.length === 0) continue;
        const enough = item.atLeastOneOf.includes(one.name);
        expect(
          refuses({ [one.name]: sample(one) }) === null,
          `${item.type}.${one.name} alone`,
        ).toBe(enough);
        said.push(`${item.type}.${one.name}`);
      }
      for (const [first, second] of item.increasing) {
        const early = "2026-01-01T00:00:00.000Z";
        const late = "2026-02-01T00:00:00.000Z";
        expect(refuses({ [first]: early, [second]: late })).toBeNull();
        expect(refuses({ [first]: late, [second]: early })).not.toBeNull();
        said.push(`${item.type}:${first}<${second}`);
      }
      for (const rows of item.settings.filter((one) => one.atLeastOneOf)) {
        const row = Object.fromEntries(
          rows.fields!.filter((one) => one.required).map((one) => [one.name, sample(one)]),
        );
        expect(refuses({ [rows.name]: [row] })).not.toBeNull();
        for (const name of rows.atLeastOneOf!) {
          expect(refuses({ [rows.name]: [{ ...row, [name]: 1 }] })).toBeNull();
          said.push(`${item.type}.${rows.name}[].${name}`);
        }
      }
    }
    expect(said).toEqual(
      expect.arrayContaining([
        "USAGE_LIMIT.maxTotal",
        "SCOPE.includeBrands",
        "WINDOW:startsAt<endsAt",
        "TIERED.tiers[].percent",
      ]),
    );
  });

  it("🔴 F-144.2: an amount says it is in the order's currency, a percent and a count say so too", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const byType = new Map((await ruleTypes(admin.cookie)).map((item) => [item.type, item]));
    const setting = (type: string, name: string) =>
      byType.get(type)!.settings.find((one) => one.name === name)!;
    for (const [type, name] of [
      ["MIN_TOTAL", "cents"],
      ["FIXED", "cents"],
      ["CAP", "maxCents"],
      ["GIFT_WITH_PURCHASE", "minCents"],
    ] as const) {
      expect(setting(type, name), `${type}.${name}`).toMatchObject({
        unit: "minor",
        currency: "order",
      });
    }
    expect(setting("PERCENTAGE", "percent")).toMatchObject({ unit: "percent", min: 0, max: 100 });
    expect(setting("MIN_ITEMS", "count")).toMatchObject({ unit: "count", min: 1 });
    // A tier's amounts are in the same currency.
    const tiers = setting("TIERED", "tiers");
    expect(tiers.kind).toBe("rows");
    expect(tiers.fields!.find((one) => one.name === "minCents")).toMatchObject({
      unit: "minor",
      currency: "order",
    });
  });

  it("🔴 F-144.3: SCOPE says what its lists hold: entry ids of product, collection and brand", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const scope = (await ruleTypes(admin.cookie)).find((item) => item.type === "SCOPE")!;
    const refers = Object.fromEntries(scope.settings.map((one) => [one.name, one.refersTo]));
    expect(refers).toEqual({
      includeProducts: "product",
      includeCollections: "collection",
      includeBrands: "brand",
      excludeProducts: "product",
      excludeCollections: "collection",
      excludeBrands: "brand",
    });
    const spec = (
      await app.inject({ method: "GET", url: "/docs/json", headers: { cookie: admin.cookie } })
    ).json() as { paths?: Record<string, Record<string, { description?: string }>> };
    const text = spec.paths?.["/admin/coupons/rule-types"]?.get?.description ?? "";
    expect(text).toMatch(/entry/);
    expect(text).toMatch(/brand/);
  });

  it("F-144.5: free delivery and the gift rule are described as the code behaves", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const items = await ruleTypes(admin.cookie);
    expect(items.find((one) => one.type === "GIFT_WITH_PURCHASE")!.legacy).toBe(true);
    expect(items.find((one) => one.type === "FREE_SHIPPING")).toMatchObject({
      kind: "effect",
      legacy: false,
      settings: [],
    });
    expect(items.filter((one) => one.legacy).map((one) => one.type)).toEqual([
      "GIFT_WITH_PURCHASE",
    ]);
  });

  it("401 — no cookie; 403 — a customer and an admin without coupons", async () => {
    expectError(await app.inject({ method: "GET", url: "/admin/coupons/rule-types" }), 401);
    const customer = await asUser(app);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/coupons/rule-types",
          headers: { cookie: customer.cookie },
        })
      ).statusCode,
    ).toBe(403);
    const other = await asAdminWithCapability(app, ["media:manage"] as never);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/coupons/rule-types",
          headers: { cookie: other.cookie! },
        })
      ).statusCode,
    ).toBe(403);
  });
});

describe("PATCH /admin/coupons/{id} — #144: a stored gift rule saves unchanged", () => {
  async function codeWithGift(cookie: string) {
    const created = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: { cookie },
      payload: { code: "GIFTY", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const body = created.json() as { id?: string; coupon?: { id: string } };
    const id = (body.id ?? body.coupon?.id)!;
    // Stored before new gift rules were refused (F-137): written to the table, as it was then.
    const stored = [
      { type: "PERCENTAGE", config: { percent: 10 } },
      { type: "GIFT_WITH_PURCHASE", config: { giftProductId: "p-gift", minCents: 5000 } },
    ];
    await prisma.coupon.update({ where: { id }, data: { rules: stored } });
    return { id, stored };
  }
  const patch = (cookie: string, id: string, rules: unknown[]) =>
    app.inject({
      method: "PATCH",
      url: `/admin/coupons/${id}`,
      headers: { cookie },
      payload: { rules },
    });

  it("🔴 F-144.4: the rules sent back unchanged are saved, and so is a new rule beside the gift", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const { id, stored } = await codeWithGift(admin.cookie);
    expect((await patch(admin.cookie, id, stored)).statusCode).toBe(200);
    const beside = [...stored, { type: "FREE_SHIPPING", config: {} }];
    const res = await patch(admin.cookie, id, beside);
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id } })).rules).toEqual(beside);
  });

  it("F-144.4: an edited gift rule, or a new one, is still refused", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const { id, stored } = await codeWithGift(admin.cookie);
    const edited = [stored[0], { ...stored[1], config: { giftProductId: "p-other" } }];
    expect(expectError(await patch(admin.cookie, id, edited), 400, "BAD_REQUEST").message).toMatch(
      /is not added to the order/,
    );
    const fresh = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: { cookie: admin.cookie },
      payload: { code: "NEWGIFT", rules: [stored[1]] },
    });
    expect(fresh.statusCode).toBe(400);
  });
});
