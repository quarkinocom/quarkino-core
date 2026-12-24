import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { listShippingRuleHandlers } =
  await import("../../../src/services/shipping/rules/registry.js");
const { listShippingProviders } =
  await import("../../../src/services/shipping/carriers/registry.js");

/**
 * The rule types and carrier providers a shipping form is built from (#94).
 *
 * The answer is read from the registries, so what is asserted is that it IS
 * them: every rule and provider, in order, with the fields the rules declare
 * (`test/contract/shipping-rule-descriptors.test.ts` holds those to the code),
 * labelled in the request's language. The data layer is not touched.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

const PATH = "/admin/shipping/descriptors";
const get = (cookie?: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "GET",
    url: PATH,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });

type Rule = {
  type: string;
  kind: string;
  labelKey: string;
  label: string;
  atLeastOneOf: string[];
  fields: { key: string; type: string; required: boolean; label: string; fields: unknown }[] | null;
};

describe("GET /admin/shipping/descriptors — what a rule form and a carrier form are built from", () => {
  it("S1 200 — every rule and provider, in registry order, with the fields each declares", async () => {
    const admin = await asAdmin(app);
    const res = await get(admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ruleTypes: Rule[]; carrierProviders: Record<string, unknown>[] };

    expect(body.ruleTypes.map((r) => [r.type, r.kind])).toEqual(
      listShippingRuleHandlers().map((r) => [r.type, r.kind]),
    );
    const byType = new Map(body.ruleTypes.map((r) => [r.type, r]));

    // A gate with one-of keys: neither is required alone.
    const weight = byType.get("weight_range")!;
    expect(weight.atLeastOneOf).toEqual(["minGrams", "maxGrams"]);
    expect(weight.fields!.map((f) => [f.key, f.type, f.required])).toEqual([
      ["minGrams", "integer", false],
      ["maxGrams", "integer", false],
    ]);
    // A list holds the fields of its items, and a bound the handler enforces is stated.
    const tiers = byType.get("tiered_by_weight")!.fields![0]!;
    expect([tiers.key, tiers.type, tiers.required]).toEqual(["tiers", "list", true]);
    expect(
      (tiers.fields as { key: string; required: boolean; unit: string | null }[]).map((f) => [
        f.key,
        f.required,
        f.unit,
      ]),
    ).toEqual([
      ["upToGrams", false, "grams"],
      ["amountMinor", true, "minor"],
      ["currency", false, null],
    ]);
    const divisor = byType.get("volumetric_weight")!.fields!.find((f) => f.key === "divisor")!;
    expect(divisor).toMatchObject({ type: "integer", required: true, minimum: 1, maximum: null });
    // #222: a value to start from, which the rule still refuses to assume.
    expect(divisor).toMatchObject({ suggested: 5000, bound: null, source: null });
    const field = (type: string, key: string) =>
      byType.get(type)!.fields!.find((f) => f.key === key);
    expect(field("destination", "countries")).toMatchObject({ list: null, source: "countries" });
    expect(field("destination", "regions")).toMatchObject({ source: "regions" });
    expect(field("customer_group", "groups")).toMatchObject({ source: "customerGroups" });
    expect(field("provider_quote", "carrierKey")).toMatchObject({ source: "carriers" });
    expect(field("weight_range", "minGrams")).toMatchObject({ bound: "min", suggested: null });
    expect(tiers.fields).toContainEqual(
      expect.objectContaining({ key: "upToGrams", bound: "up_to" }),
    );

    expect(body.carrierProviders).toEqual([
      {
        key: "manual",
        labelKey: "shipping.provider.manual",
        label: "Manual (dispatched by hand)",
        credentialFields: [],
        // Declares nothing: a hand-dispatched carrier's settings are free-form (#906).
        configFields: null,
      },
    ]);
    expect(body.carrierProviders.map((p) => p.key)).toEqual(
      listShippingProviders().map((p) => p.key),
    );
  });

  it("S5 #172 — an amount names the key that holds its currency, a threshold and a tier's bound included", async () => {
    const admin = await asAdmin(app);
    const rules = (await get(admin.cookie)).json().ruleTypes as Rule[];
    type Amount = { key: string; unit: string | null; currency: string; currencyKey: string };
    const amounts = (type: string, list?: string) => {
      const fields = rules.find((r) => r.type === type)!.fields!;
      const from = list ? fields.find((f) => f.key === list)!.fields : fields;
      return (from as Amount[])
        .filter((f) => f.unit === "minor")
        .map((f) => [f.key, f.currency, f.currencyKey]);
    };
    expect(amounts("flat")).toEqual([["amountMinor", "order", "currency"]]);
    expect(amounts("free_over_threshold")).toEqual([["thresholdMinor", "order", "currency"]]);
    expect(amounts("order_value_range")).toEqual([
      ["minMinor", "order", "currency"],
      ["maxMinor", "order", "currency"],
    ]);
    // The tier has two currencies: the bound's and the fee's.
    expect(amounts("tiered_by_price", "tiers")).toEqual([
      ["upToMinor", "order", "upToCurrency"],
      ["amountMinor", "order", "currency"],
    ]);
    const weight = rules.find((r) => r.type === "weight_range")!.fields![0]!;
    expect(weight).toMatchObject({ currency: null, currencyKey: null });
  });

  it("S2 — a rule without fields would be listed with null, a provider without credentials with null", async () => {
    const { addTestShippingRule, removeTestShippingRule } =
      await import("../../../src/services/shipping/rules/registry.js");
    const { addTestShippingProvider, removeTestShippingProvider } =
      await import("../../../src/services/shipping/carriers/registry.js");
    const noop = () => Promise.resolve([]);
    addTestShippingRule({
      type: "module_rule",
      kind: "gate",
      evaluate: () => ({ ok: true }),
    });
    addTestShippingProvider({
      key: "module_carrier",
      quote: noop,
      createShipment: () => Promise.reject(new Error("not used")),
      track: noop,
      cancel: () => Promise.resolve(),
    });
    try {
      const admin = await asAdmin(app);
      const body = (await get(admin.cookie)).json();
      const rule = body.ruleTypes.at(-1);
      expect(rule).toMatchObject({ type: "module_rule", atLeastOneOf: [], fields: null });
      // No catalogue entry: the label is the key, which a form can tell from a name.
      expect(rule.label).toBe(rule.labelKey);
      expect(body.carrierProviders.at(-1)).toMatchObject({
        key: "module_carrier",
        credentialFields: null,
        // Declared nothing: the settings are an open object (#145).
        configFields: null,
      });
    } finally {
      removeTestShippingRule("module_rule");
      removeTestShippingProvider("module_carrier");
    }
  });

  it("S3 — the labels come in the request's language, both of them", async () => {
    const admin = await asAdmin(app);
    const en = (await get(admin.cookie, { "accept-language": "en" })).json();
    const fa = (await get(admin.cookie, { "accept-language": "fa" })).json();
    const flat = (body: typeof en) => body.ruleTypes.find((r: Rule) => r.type === "flat");
    expect(flat(en).label).toBe("Flat fee");
    expect(flat(fa).label).toBe("هزینهٔ ثابت");
    expect(flat(fa).fields[0].label).toBe("هزینه");
    expect(fa.carrierProviders[0].label).not.toBe(en.carrierProviders[0].label);
    // The keys do not move with the language.
    expect(flat(fa).labelKey).toBe(flat(en).labelKey);
  });

  it("S4 401 then 403 — no cookie, a customer, an admin without the capability", async () => {
    expect((await get()).statusCode).toBe(401);
    const user = await asUser(app);
    expect((await get(user.cookie)).statusCode).toBe(403);
    const without = await asAdminWithout(app, "shipping:manage");
    expect((await get(without.cookie)).statusCode).toBe(403);
  });
});
