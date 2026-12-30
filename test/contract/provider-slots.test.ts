import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { SlotName } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import * as generation from "../../src/services/automation/providers/generation-registry.js";
import * as translation from "../../src/services/automation/providers/registry.js";
import * as vision from "../../src/services/automation/providers/vision-registry.js";
import * as coupons from "../../src/services/coupon/registry.js";
import * as reminders from "../../src/services/notifications/reminders/registry.js";
import * as claimEffects from "../../src/services/order/claim/claim-effects.js";
import * as orderEffects from "../../src/services/order/workflow/effect-registry.js";
import * as payments from "../../src/services/payments/providers/registry.js";
import type { PaymentProvider } from "../../src/services/payments/providers/types.js";
import * as carriers from "../../src/services/shipping/carriers/registry.js";
import * as shippingRules from "../../src/services/shipping/rules/registry.js";

/**
 * The providers, by manifest rather than by side-effect import (M72 T72.4).
 *
 * Payment gateways, the carrier, the shipping and coupon rule types, and the
 * three kinds of automation vendor used to exist because some file imported
 * the file that registered them. A gateway a webhook needed was there only if
 * the webhook's controller happened to import the barrel first. Now each is
 * listed in the manifest that owns it, the registry holds what is composed,
 * and nothing can register anything from anywhere else.
 */

/** What each registry held before this task, read from the code on 2026-09-28. */
const TODAY: Record<string, readonly string[]> = {
  paymentProviders: [
    "aqayepardakht",
    "asanpardakht",
    "bitpay_ir",
    "irankish",
    "mellat",
    "nextpay",
    "offline",
    "parsian",
    "pasargad",
    "payping",
    "sadad",
    "saman",
    "stripe",
    "vandar",
    "zarinpal",
    "zibal",
  ],
  shippingProviders: ["manual"],
  shippingRules: [
    "category_allow",
    "category_deny",
    "customer_group",
    "destination",
    "dimension_limit",
    "flat",
    "fragile_surcharge",
    "free_over_threshold",
    "handling_fee",
    "item_count",
    "order_value_range",
    "per_item",
    "per_kg",
    "percent_of_subtotal",
    "product_kind",
    "provider_quote",
    "tiered_by_price",
    "tiered_by_weight",
    "volumetric_weight",
    "weight_range",
  ],
  couponRules: [
    "AUDIENCE",
    "BUY_X_GET_Y",
    "CAP",
    "COUNTRY",
    "CURRENCY",
    "CUSTOMER_ALLOWLIST",
    "CUSTOMER_GROUP",
    "FIRST_ORDER",
    "FIXED",
    "FREE_SHIPPING",
    "GIFT_WITH_PURCHASE",
    "MIN_ITEMS",
    "MIN_TOTAL",
    "NEW_CUSTOMER",
    "ONE_PER_CUSTOMER",
    "PERCENTAGE",
    "SCOPE",
    "SHIP_TO_DIVISION",
    "TIERED",
    "USAGE_LIMIT",
    "VIP_ONLY",
    "WINDOW",
  ],
  translationProviders: ["echo", "http_json", "openai_compatible"],
  generationProviders: ["echo", "http_json", "openai_compatible"],
  visionProviders: ["echo", "http_json", "openai_compatible"],
};

/** Each slot, the unit that owns it, and how its registry answers what it holds. */
const SLOTS: readonly [SlotName, "payments" | "commerce" | "kernel", () => string[]][] = [
  // The payments module's since M81 T81.7; commerce brings it, so it is off where commerce is.
  ["paymentProviders", "payments", () => payments.listPaymentProviderKeys()],
  ["shippingProviders", "commerce", () => carriers.listShippingProviderKeys()],
  ["shippingRules", "commerce", () => shippingRules.listShippingRuleTypes()],
  ["couponRules", "commerce", () => coupons.listRuleTypes()],
  ["translationProviders", "kernel", () => translation.listTranslationProviderKeys()],
  ["generationProviders", "kernel", () => generation.listGenerationProviderKeys()],
  ["visionProviders", "kernel", () => vision.listVisionProviderKeys()],
];

// Every module an instance runs by default. `chat_bots`, which is opt-in,
// contributes a payment provider and a channel provider from outside their
// owners: that is M81 T81.16's own proof, held in its tests, and it is left
// out here so "exactly the providers the core had" keeps its meaning.
const DEFAULT_MODULES = MODULES.modules.filter((module) => !module.optIn);
const everyModule = composeUnits(selectModules(DEFAULT_MODULES).units);
/**
 * The units chosen, with the units the process knows beside them, as an entry
 * point composes them (M76 D76.4): commerce declares its own slots (D76.8), and
 * a process that knows commerce and does not run it answers them empty.
 */
const composeChoice = (choice: Parameters<typeof selectModules>[0]) => {
  const selection = selectModules(choice);
  return composeUnits(selection.units, selection.known);
};

const withoutCommerce = composeChoice(["content", "engagement"]);

const contributedKeys = (id: string, slot: SlotName) =>
  (
    (MODULES.units.find((unit) => unit.id === id)?.contributes[slot] ?? []) as readonly {
      key?: string;
      type?: string;
    }[]
  )
    .map((entry) => entry.key ?? entry.type ?? "")
    .sort();

/** Every `.ts` file under `src`, but the generated client. */
function sourceFiles(dir = "src"): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (path === join("src", "generated")) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** A relative import taken for its side effect alone: `import "./x.js";`. */
const SIDE_EFFECT_IMPORT = /^import\s+["']\.{1,2}\//m;

describe("nothing registers itself by being imported (AC1)", () => {
  it("has no side-effect import of a relative module anywhere in src", () => {
    const files = sourceFiles();
    const offenders = files.filter((file) => SIDE_EFFECT_IMPORT.test(readFileSync(file, "utf8")));
    expect(
      offenders,
      "a module that must be imported for its side effect is a registration the manifests " +
        "cannot see: list what it registers in its owner's manifest instead",
    ).toEqual([]);
    // Not vacuous: the walk reached the tree, and the pattern matches the thing it forbids.
    expect(files.length).toBeGreaterThan(1000);
    expect(SIDE_EFFECT_IMPORT.test('import "./stripe.provider.js";')).toBe(true);
    expect(SIDE_EFFECT_IMPORT.test('import { a } from "./a.js";')).toBe(false);
  });
});

describe("every module enabled: exactly the providers the core had (AC2)", () => {
  it.each(SLOTS)("%s holds today's entries, composed or not", (slot, _owner, read) => {
    expect(runInComposition(everyModule, read)).toEqual(TODAY[slot]);
    // Where nothing was composed (a script, a unit test), the same set answers.
    expect(read()).toEqual(TODAY[slot]);
  });

  it.each(SLOTS)("%s is contributed by its owner, and by nobody else", (slot, owner) => {
    expect(contributedKeys(owner, slot)).toEqual(TODAY[slot]);
    for (const unit of [MODULES.kernel, ...DEFAULT_MODULES].filter(
      (candidate) => candidate.id !== owner,
    )) {
      expect(unit.contributes[slot], `${unit.id} contributes to ${slot}`).toBeUndefined();
    }
  });

  it("holds none of commerce's where commerce is off, and all of the kernel's", () => {
    for (const [slot, owner, read] of SLOTS) {
      expect(runInComposition(withoutCommerce, read), slot).toEqual(
        owner === "kernel" ? TODAY[slot] : [],
      );
    }
  });
});

// --- A module from outside the core, bringing a gateway.

const probeGateway = (over: Partial<PaymentProvider> = {}): PaymentProvider => ({
  key: "probe_pay",
  label: "Probe Pay",
  startPayment: () =>
    Promise.resolve({ kind: "redirect" as const, providerRef: "probe-1", status: "pending" }),
  refund: () => Promise.resolve({ kind: "gateway" as const, ref: "probe-refund" }),
  ...over,
});
const gatewayModule = (provider: PaymentProvider) =>
  defineModule({
    id: "probe_gateway",
    label: "Probe gateway",
    description: "Contributes one payment gateway.",
    dependsOn: ["commerce"],
    contributes: { paymentProviders: [provider] },
  });

describe("a webhook resolves its gateway from the composition (AC3)", () => {
  let every: FastifyInstance;
  let withProbe: FastifyInstance;
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;

  beforeAll(async () => {
    // Armed, so the answer after the lookup is a refused signature rather than
    // an unconfigured surface: 401 means the gateway was found, 404 that it was not.
    process.env.PAYMENT_WEBHOOK_SECRET = "whsec_provider_slots";
    every = await buildApp({ modules: "all" });
    withProbe = await buildApp({
      modules: ["content", "commerce", gatewayModule(probeGateway())],
    });
    await Promise.all([every.ready(), withProbe.ready()]);
  });
  afterAll(async () => {
    await every?.close();
    await withProbe?.close();
    if (secret === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
    else process.env.PAYMENT_WEBHOOK_SECRET = secret;
  });

  const post = (app: FastifyInstance, key: string) =>
    app.inject({
      method: "POST",
      url: `/webhooks/payment/${key}`,
      headers: { "content-type": "application/json", "x-signature": "not-a-signature" },
      payload: "{}",
    });

  it("finds zarinpal, which commerce lists, with no import of the provider barrel", async () => {
    const controller = readFileSync(
      "src/controllers/webhooks/payment-webhook.controller.ts",
      "utf8",
    );
    expect(controller).not.toMatch(/providers\/index\.js/);
    expect((await post(every, "zarinpal")).statusCode).toBe(401);
  });

  it("finds a gateway a module contributes, only where that module runs", async () => {
    expect((await post(withProbe, "probe_pay")).statusCode).toBe(401);
    expect((await post(every, "probe_pay")).statusCode).toBe(404);
  });
});

describe("a key has one owner (AC4)", () => {
  it("refuses a module contributing a gateway keyed stripe, naming both", () => {
    const impostor = gatewayModule(probeGateway({ key: "stripe", label: "Not Stripe" }));
    expect(() => composeChoice(["content", "commerce", impostor])).toThrow(
      '"stripe" is contributed to paymentProviders twice: by "payments" and by "probe_gateway".',
    );
  });
});

describe("registration is the composition's (AC5)", () => {
  it("exports no register function from any provider registry", () => {
    const registries = {
      payments,
      carriers,
      shippingRules,
      coupons,
      translation,
      generation,
      vision,
      reminders,
      orderEffects,
      claimEffects,
    };
    for (const [name, registry] of Object.entries(registries)) {
      expect(
        Object.keys(registry).filter((key) => /^register[A-Z]/.test(key)),
        name,
      ).toEqual([]);
    }
    // And at the type level: re-exporting one makes each directive unused,
    // which fails the test typecheck.
    // @ts-expect-error -- the gateways are commerce's, composed at boot.
    void payments.registerPaymentProvider;
    // @ts-expect-error -- the carrier is commerce's.
    void carriers.registerShippingProvider;
    // @ts-expect-error -- the shipping rules are commerce's.
    void shippingRules.registerRule;
    // @ts-expect-error -- the coupon rules are commerce's.
    void coupons.registerRule;
    // @ts-expect-error -- the translation vendors are the kernel's.
    void translation.registerTranslationProvider;
    // @ts-expect-error -- the generation vendors are the kernel's.
    void generation.registerGenerationProvider;
    // @ts-expect-error -- the vision vendors are the kernel's.
    void vision.registerVisionProvider;
  });
});

describe("a contributed provider implements its whole port (AC6)", () => {
  const refused = (provider: PaymentProvider) => () =>
    composeChoice(["content", "commerce", gatewayModule(provider)]);

  it("accepts a gateway that implements what it declares", () => {
    expect(refused(probeGateway({ supportsCurrency: (code) => code === "EUR" }))).not.toThrow();
  });

  it("refuses a supportsCurrency that is not a function", () => {
    expect(refused(probeGateway({ supportsCurrency: true as never }))).toThrow(
      /declares `supportsCurrency` as a boolean/,
    );
  });

  it("refuses mandates declared and not implemented", () => {
    expect(
      refused(
        probeGateway({
          supportsMandates: true,
          authoriseMandate: () => Promise.resolve(null),
          chargeMandate: () =>
            Promise.resolve({ kind: "succeeded" as const, providerRef: "c", status: "ok" }),
        }),
      ),
    ).toThrow(/declares `supportsMandates` and does not implement `revokeMandate`/);
  });

  it("refuses returns declared and not implemented", () => {
    expect(refused(probeGateway({ supportsReturn: true }))).toThrow(
      /declares `supportsReturn` and does not implement `completeReturn`/,
    );
  });

  it("refuses a gateway missing a method every gateway must have", () => {
    expect(refused(probeGateway({ refund: undefined as never }))).toThrow(
      /does not implement `refund`/,
    );
  });

  it("holds every other provider slot to its port too", () => {
    const contributing = (contributes: object) => () =>
      composeChoice([
        "content",
        "commerce",
        defineModule({
          id: "probe_ports",
          label: "Probe ports",
          description: "Contributes one malformed provider.",
          dependsOn: ["commerce"],
          contributes,
        }),
      ]);
    const cases: [object, RegExp][] = [
      [
        { shippingProviders: [{ key: "probe_carrier", quote: () => Promise.resolve([]) }] },
        /does not implement `createShipment`/,
      ],
      [
        { shippingRules: [{ type: "probe_rate", kind: "rate" }] },
        /is a rate and does not implement `rate`/,
      ],
      [
        { couponRules: [{ type: "PROBE_GATE", kind: "gate", config: {} }] },
        /is a gate and does not implement `evaluate`/,
      ],
      [
        { translationProviders: [{ key: "probe_mt", label: "Probe MT", credentialFields: [] }] },
        /does not implement `translate`/,
      ],
      [
        { generationProviders: [{ key: "probe_gen", label: "Probe", credentialFields: [] }] },
        /does not implement `generate`/,
      ],
      [
        { visionProviders: [{ key: "probe_eye", label: "Probe", credentialFields: [] }] },
        /does not implement `describeImage`/,
      ],
    ];
    for (const [contributes, message] of cases) {
      expect(contributing(contributes), JSON.stringify(Object.keys(contributes))).toThrow(message);
    }
  });
});
