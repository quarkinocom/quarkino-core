import { prisma } from "../../../database/prisma.js";
import { whereForOrg } from "../../authz/scope.js";
import { listActiveCurrencies } from "../../currency/currency.service.js";
import type {
  SaleFieldDefinition,
  SaleOptionsPort,
  SaleOptionsSource,
  SalePanelDefinition,
} from "./types.js";

/**
 * The options port (M29 T29.2/T29.4): the one place a sale-rule field's dynamic
 * choices are loaded from the database, keeping the registry itself pure.
 *
 * Loading is LAZY by source — only the lists some visible panel actually asks
 * for are queried — so a descriptor for a type with no reference fields costs
 * zero extra queries, and adding a panel never silently taxes every other read.
 */

/** Which dynamic source a field draws on (undefined for a static/plain field). */
function sourceOf(field: SaleFieldDefinition): SaleOptionsSource | undefined {
  if ("options" in field && field.options) return undefined;
  if ("optionsSource" in field && field.optionsSource) return field.optionsSource;
  switch (field.type) {
    case "term_ref":
      return "terms";
    case "shipping_method_ref":
      return "shippingMethods";
    case "currency_ref":
      return "currencies";
    case "tax_class_ref":
      return "taxClasses";
    case "form_ref":
      return "forms";
    default:
      return undefined;
  }
}

/** The distinct sources a panel set needs resolved. */
export function requiredOptionSources(panels: SalePanelDefinition[]): SaleOptionsSource[] {
  const sources = new Set<SaleOptionsSource>();
  for (const panel of panels) {
    for (const field of panel.fields) {
      const source = sourceOf(field);
      if (source) sources.add(source);
    }
  }
  return [...sources];
}

async function loadSource(
  source: SaleOptionsSource,
  organizationId: string,
): Promise<SaleOptionsPort[SaleOptionsSource]> {
  switch (source) {
    case "terms": {
      const rows = await prisma.term.findMany({
        select: { id: true, name: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      });
      return rows.map((r) => ({ value: r.id, label: r.name }));
    }
    case "shippingMethods": {
      const rows = await prisma.shippingMethod.findMany({
        where: { enabled: true },
        select: { id: true, title: true },
        orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
      });
      return rows.map((r) => ({ value: r.id, label: r.title }));
    }
    case "currencies": {
      const rows = await listActiveCurrencies();
      return rows.map((c) => ({
        value: c.code,
        label: `${c.code}${c.symbol ? ` (${c.symbol})` : ""}`,
      }));
    }
    case "forms": {
      // The one organisation-owned source in this port. The rest — terms, tax
      // classes, customer groups, currencies, shipping methods — are the
      // instance's own vocabulary, so they answer the same everywhere.
      const rows = await prisma.form.findMany({
        where: whereForOrg("own_org", organizationId),
        select: { slug: true, title: true },
        orderBy: { title: "asc" },
      });
      return rows.map((r) => ({ value: r.slug, label: r.title }));
    }
    case "taxClasses": {
      const rows = await prisma.taxClass.findMany({
        select: { key: true, name: true },
        orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
      });
      return rows.map((r) => ({ value: r.key, label: r.name }));
    }
    case "customerGroups": {
      const rows = await prisma.customerGroup.findMany({
        select: { key: true, name: true },
        orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
      });
      return rows.map((r) => ({ value: r.key, label: r.name }));
    }
    // A single instance-wide order workflow today (T29.13); until it is many,
    // the source stays unresolved, which the validator reads as "cannot check
    // membership" rather than "nothing is valid" — so the field is never broken.
    case "orderWorkflows":
      return undefined;
  }
}

/** Resolve exactly the option lists the given panels need. */
export async function loadSaleOptions(
  panels: SalePanelDefinition[],
  organizationId: string,
): Promise<SaleOptionsPort> {
  const sources = requiredOptionSources(panels);
  if (sources.length === 0) return {};

  const loaded = await Promise.all(sources.map((s) => loadSource(s, organizationId)));
  const port: SaleOptionsPort = {};
  sources.forEach((source, i) => {
    const options = loaded[i];
    if (options) port[source] = options;
  });
  return port;
}
