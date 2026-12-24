import { prisma } from "../../../database/prisma.js";
import { resolveSaleRules } from "../../commerce/sale-rules/resolve.js";
import { findDefaultTaxClass } from "../../../repositories/commerce/tax.repository.js";
import { taxReport } from "../../reports/tax-report.service.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * Commerce configuration widgets (M29 T29.18e). Two capability-gated, read-only
 * summaries an operator uses to spot a mis-set shop at a glance:
 *
 *   - `commerce.rules` — per shop type: the main currency, the tax behaviour,
 *     and any misconfiguration (pricing on with no currency; a non-`NONE` tax
 *     behaviour with no default tax class). Never a rate id or a secret.
 *   - `commerce.wallet` — the outstanding store-credit liability per currency
 *     (the sum of materialised wallet balances), so finance can see what the
 *     business owes its customers.
 */
export const commerceWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "commerce.rules",
    title: "Commerce rules",
    titleKey: "commerce_widget.commerce_rules.title",
    description: "Per shop type: currency, tax behaviour, and misconfiguration warnings.",
    descriptionKey: "commerce_widget.commerce_rules.description",
    icon: "sliders",
    category: "sales",
    capability: "settings:manage",
    answersFor: {
      kind: "shared",
      because: "the sale rules of a content type are the instance's, in its type settings",
    },
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async () => {
      const [types, defaultTaxClass] = await Promise.all([
        prisma.contentType.findMany({ select: { key: true, name: true } }),
        findDefaultTaxClass(),
      ]);

      const items: Record<string, unknown>[] = [];
      for (const type of types) {
        const rules = await resolveSaleRules(type.key);
        if (!rules.enabled) continue; // not a shop type

        const values = rules.values;
        const pricingEnabled = values.pricing_enabled === true;
        const currency = typeof values.currency_main === "string" ? values.currency_main : null;
        const taxBehavior = typeof values.tax_behavior === "string" ? values.tax_behavior : "NONE";

        const warnings: string[] = [];
        if (pricingEnabled && !currency) warnings.push("no_main_currency");
        if (taxBehavior !== "NONE" && !defaultTaxClass) warnings.push("no_default_tax_class");

        items.push({
          type: type.key,
          name: type.name,
          currency,
          taxBehavior,
          pricingEnabled,
          warnings,
        });
      }
      return { kind: "list", items };
    },
  }),

  defineDashboardWidget({
    key: "commerce.tax_summary",
    title: "Tax collected",
    titleKey: "commerce_widget.commerce_tax_summary.title",
    description:
      "Net, tax and gross collected over the range, per currency (from order snapshots).",
    descriptionKey: "commerce_widget.commerce_tax_summary.description",
    icon: "receipt",
    category: "sales",
    capability: "orders:manage",
    answersFor: { kind: "organization" },
    feature: "checkout",
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const report = await taxReport({
        from: ctx.range.since,
        to: ctx.range.until,
        granularity: "month",
        organizationId: ctx.admin.organizationId,
      });
      // Roll the per-(period, jurisdiction, bucket) groups up to one row per
      // currency — a headline "what did we collect" figure, never converted.
      const byCurrency = new Map<
        string,
        { netMinor: number; taxMinor: number; grossMinor: number }
      >();
      for (const g of report.groups) {
        const acc = byCurrency.get(g.currency) ?? { netMinor: 0, taxMinor: 0, grossMinor: 0 };
        acc.netMinor += g.netMinor;
        acc.taxMinor += g.taxMinor;
        acc.grossMinor += g.grossMinor;
        byCurrency.set(g.currency, acc);
      }
      const items = [...byCurrency.entries()].map(([currency, v]) => ({ currency, ...v }));
      return { kind: "list", items };
    },
  }),
];
