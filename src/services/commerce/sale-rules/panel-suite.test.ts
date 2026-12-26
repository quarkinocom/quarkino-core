import { describe, expect, it } from "vitest";
import { ALL_SALE_PANELS } from "./panels.js";
import { DEFAULT_SALE_CAPABILITY, allSalePanels, visibleSalePanels } from "./registry.js";
import { COMMERCE_CATALOGUES } from "../../../modules/commerce/messages/index.js";
import type { Capability } from "../../authz/capabilities.js";

/**
 * M29 T29.16 — the panel suite as a whole: every section from the owner's Quark
 * screenshot now exists, each declares the narrowest capability, and the
 * client's "Stripe is never a listed payment method" rule holds.
 */
describe("sale-rule panel suite (T29.16)", () => {
  const byKey = new Map(ALL_SALE_PANELS.map((p) => [p.key, p]));

  it("registers every panel in the mapping table", () => {
    for (const key of [
      "general",
      "product_code",
      "inventory",
      "currencies",
      "tax",
      "campaigns",
      "coupons",
      "fulfillment",
      "reservation",
      "shipping",
      "digital",
      "payment",
      "customer",
      "invoice",
    ]) {
      expect(byKey.has(key)).toBe(true);
    }
  });

  it("gives each new panel the narrowest capability (AC10)", () => {
    const cap = (key: string): Capability =>
      byKey.get(key)?.requiredCapability ?? DEFAULT_SALE_CAPABILITY;
    expect(cap("fulfillment")).toBe("orders:manage");
    expect(cap("payment")).toBe("orders:manage");
    expect(cap("shipping")).toBe("shipping:manage");
    // Shop-shape panels are settings-only — a fulfillment admin must not see them.
    for (const key of ["general", "product_code", "inventory", "customer", "invoice"]) {
      expect(cap(key)).toBe("settings:manage");
    }
  });

  it("a fulfillment-role admin sees exactly the fulfillment/shipping/payment panels", () => {
    const held = new Set<Capability>(["orders:manage", "shipping:manage", "coupons:manage"]);
    const visible = visibleSalePanels({
      featureEnabled: () => true,
      hasCapability: (c) => held.has(c),
    }).map((p) => p.key);
    expect(visible).toEqual([
      "payment",
      "fulfillment",
      "shipping",
      "digital",
      "campaigns",
      "coupons",
      "wallet",
    ]);
  });

  it("never lists Stripe as a payment method (client rule)", () => {
    const payment = byKey.get("payment");
    const methods = payment?.fields.find((f) => f.key === "payment_methods");
    const options = methods && "options" in methods ? (methods.options ?? []) : [];
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.value.toLowerCase()).not.toContain("stripe");
      expect((option.labelKey ?? "").toLowerCase()).not.toContain("stripe");
    }
    expect(JSON.stringify(payment)).not.toMatch(/stripe/i);
  });

  it("guards the product-code prefix behind auto-generate (dependsOn)", () => {
    const prefix = byKey.get("product_code")?.fields.find((f) => f.key === "product_code_prefix");
    expect(prefix?.dependsOn).toEqual({ field: "product_code_auto_generate", equals: true });
  });

  it("orders panels deterministically, the checkout group first", () => {
    const keys = allSalePanels().map((p) => p.key);
    // Group "checkout" sorts before fulfillment/general/money; within it the
    // sortOrders are payment(1) → customer(2) → invoice(3).
    expect(keys.slice(0, 3)).toEqual(["payment", "customer", "invoice"]);
  });

  it("🔴 has every title, label and hint of every panel in both languages (#349)", () => {
    const keys = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      for (const [name, inner] of Object.entries(value)) {
        if (/^(title|description|label|hint)Key$/.test(name) && typeof inner === "string") {
          keys.add(inner);
        } else collect(inner);
      }
    };
    ALL_SALE_PANELS.forEach(collect);
    expect(keys.size).toBeGreaterThan(ALL_SALE_PANELS.length);
    for (const locale of ["en", "fa"]) {
      const named = new Set(
        COMMERCE_CATALOGUES.filter((each) => each.locale === locale).flatMap((each) =>
          Object.keys(each.messages),
        ),
      );
      expect(
        [...keys].filter((key) => !named.has(key)),
        locale,
      ).toEqual([]);
    }
  });
});
