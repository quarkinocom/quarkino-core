import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No branch on the kind of a line outside its registry (M76 T76.5 AC4).
 *
 * The kind of an order line is a strategy a module may add
 * (`commerce.order.lineKind`), so code that compares a line's kind with a
 * name — or with one of the built-in kinds — decides for three kinds what a
 * fourth would need decided too. Before T76.5 there were 22 lines naming
 * `PHYSICAL`, `DIGITAL` or `SERVICE` in `src/`, and six of them were such
 * comparisons.
 *
 * The same three words are also the tax layer's `SupplyKind` (the
 * place-of-supply rule a kind falls under, closed because the rules are the
 * law's) and, for `DIGITAL`, a `DeliveryType`. A text scan cannot tell those
 * apart from a line kind, so every line that names one is pinned here, by file
 * and by its text, with the reason it may: a new one fails, and a pinned one
 * that is gone fails too, so the list is always the population. The built-in
 * kind objects are held the same way, since `lineKindFor(k) === DIGITAL_KIND`
 * is the same branch spelt differently.
 */

const SRC = join(process.cwd(), "src");
const NAMED = /["'](PHYSICAL|DIGITAL|SERVICE)["']|\b(PHYSICAL|DIGITAL|SERVICE)_KIND\b/;

const THE_REGISTRY = "the registry: the built-in kinds, and the supply rule each falls under";
const SUPPLY = "the tax layer's supply vocabulary, closed on purpose (D76.7)";
const DELIVERY = "a DeliveryType, not a kind of line";

const ACTOR =
  "an actor's kind, not a kind of line: a service client acting with its own key (M81 T81.13, D81.11)";

const PINNED: Readonly<Record<string, string>> = {
  "services/catalog/product-kind.ts: export const PHYSICAL_KIND = defineLineKind({": THE_REGISTRY,
  'services/catalog/product-kind.ts: supply: "PHYSICAL",': THE_REGISTRY,
  "services/catalog/product-kind.ts: export const DIGITAL_KIND = defineLineKind({": THE_REGISTRY,
  'services/catalog/product-kind.ts: supply: "DIGITAL",': THE_REGISTRY,
  "services/catalog/product-kind.ts: export const SERVICE_KIND = defineLineKind({": THE_REGISTRY,
  'services/catalog/product-kind.ts: supply: "SERVICE",': THE_REGISTRY,
  // The gift packaging line's kind takes its supply from the physical kind's.
  "services/catalog/product-kind.ts: supply: PHYSICAL_KIND.implementation.supply,": THE_REGISTRY,
  "services/catalog/product-kind.ts: export const BUILT_IN_LINE_KINDS = [PHYSICAL_KIND, DIGITAL_KIND, SERVICE_KIND] as const;":
    THE_REGISTRY,
  "services/catalog/product-kind.ts: export const DEFAULT_PRODUCT_KIND: ProductKind = storedKind(PHYSICAL_KIND.key);":
    "the kind a product that names none is: every product before kinds",
  'services/commerce/tax/place-of-supply.ts: export type SupplyKind = "PHYSICAL" | "DIGITAL" | "SERVICE" | "SERVICE_IN_PERSON";':
    SUPPLY,
  'services/commerce/tax/place-of-supply.ts: "PHYSICAL",': `${SUPPLY}: its list`,
  'services/commerce/tax/place-of-supply.ts: "DIGITAL",': `${SUPPLY}: its list`,
  'services/commerce/tax/place-of-supply.ts: "SERVICE",': `${SUPPLY}: its list`,
  'services/commerce/tax/place-of-supply.ts: export const DEFAULT_SUPPLY_KIND: SupplyKind = "PHYSICAL";':
    SUPPLY,
  'services/reports/document-report.service.ts: supplyKind: snapshot.tax?.supplyKind ?? "PHYSICAL",': `${SUPPLY}: a document snapshot written before supplies were recorded`,
  'services/reports/tax-report.service.ts: supplyKind: tax?.supplyKind ?? "PHYSICAL",': `${SUPPLY}: an order snapshot written before supplies were recorded`,
  'services/order/order-composition.ts: let deliveryType: DeliveryType = "DIGITAL";': DELIVERY,
  'models/shipping/shipping.schemas.ts: const DELIVERY_TYPES = ["HOME_DELIVERY", "PRIVATE_PICKUP", "DIGITAL"] as const;':
    DELIVERY,
  'services/commerce/recipe-kinds.ts: deliveryType?: "HOME_DELIVERY" | "PRIVATE_PICKUP" | "DIGITAL";': `${DELIVERY}: a shipping method step's, in its data type (M76 D76.9)`,
  'services/commerce/recipe-kinds.ts: enum: ["HOME_DELIVERY", "PRIVATE_PICKUP", "DIGITAL"],': `${DELIVERY}: a shipping method step's, in its data schema (M76 D76.9)`,
  'lib/request-context.ts: kind: "ADMIN" | "CUSTOMER" | "SYSTEM" | "IMPERSONATED" | "SERVICE";': `${ACTOR}: its list`,
  'lib/request-context.ts: ): Exclude<RequestActor["kind"], "SERVICE"> {': `${ACTOR}: stored as SYSTEM while the change ledger's vocabulary has no value for a client`,
  'lib/request-context.ts: return kind === "SERVICE" ? "SYSTEM" : kind;': `${ACTOR}: stored as SYSTEM while the change ledger's vocabulary has no value for a client`,
  'plugins/client-auth.plugin.ts: setRequestActor({ id: verdict.client.id, kind: "SERVICE" });': `${ACTOR}: where a request becomes one`,
  'repositories/audit/audit-log.repository.ts: return actor?.kind === "SERVICE" ? actor.id : undefined;': `${ACTOR}: the audit row names the client`,
  'services/membership/cycle.service.ts: import { SERVICE_KIND } from "../catalog/product-kind.js";':
    "a renewal is a service: the line of an invoice whose cycle recorded no kind",
  "services/membership/cycle.service.ts: kind: basis.lineKind ?? SERVICE_KIND.key,":
    "a renewal is a service: the line of an invoice whose cycle recorded no kind",
  'services/membership/renewal.service.ts: import { SERVICE_KIND } from "../catalog/product-kind.js";':
    "a renewal is a service: the line of a cycle opened from an attempt that predates cycles",
  "services/membership/renewal.service.ts: lineKind: SERVICE_KIND.key,":
    "a renewal is a service: the line of a cycle opened from an attempt that predates cycles",
  "services/order/order-desk.service.ts: SERVICE_KIND,":
    "the desk's tax-class probe is a line of the built-in service kind",
  "services/order/order-desk.service.ts: kind: storedKind(SERVICE_KIND.key),":
    "the desk's tax-class probe is a line of the built-in service kind",
  "services/order/order-desk.service.ts: lineKind: SERVICE_KIND.implementation,":
    "the desk's tax-class probe is a line of the built-in service kind",
};

/** Every line of `src/` that names a kind, as `<file>: <trimmed line>`, and how many files were read. */
function namedLines(): { found: string[]; files: number } {
  const found: string[] = [];
  let files = 0;
  for (const entry of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".ts") || entry.endsWith(".test.ts") || entry.startsWith("generated/")) {
      continue;
    }
    files += 1;
    const lines = readFileSync(join(SRC, entry), "utf8").split("\n");
    for (const line of lines) {
      const text = line.trim();
      // A comment may say PHYSICAL; only code can branch on it.
      if (text.startsWith("*") || text.startsWith("//") || text.startsWith("/*")) continue;
      if (NAMED.test(text)) found.push(`${entry}: ${text}`);
    }
  }
  return { found, files };
}

describe("the kind of a line is asked, never named (M76 T76.5 AC4)", () => {
  const { found, files } = namedLines();

  it("reads the whole tree, and finds the registry in it", () => {
    expect(files).toBeGreaterThan(1000);
    expect(found).toContain('services/catalog/product-kind.ts: supply: "DIGITAL",');
  });

  it("finds each line once, so a pin cannot cover a second copy of itself", () => {
    expect(found.filter((key, index) => found.indexOf(key) !== index)).toEqual([]);
  });

  it("names a kind nowhere but where the list below says why", () => {
    const unexplained = found.filter((key) => !(key in PINNED));
    expect(
      unexplained,
      "these name PHYSICAL, DIGITAL or SERVICE, or a built-in kind, outside the registry. Ask the " +
        "line's kind (`requireLineKind(line.kind).holdsStock`) rather than comparing its name; if " +
        "the word is the tax layer's supply or a delivery type, pin it here with the reason",
    ).toEqual([]);
  });

  it("pins nothing that is no longer there", () => {
    const stale = Object.keys(PINNED).filter((key) => !found.includes(key));
    expect(stale, "pinned, and no longer in src/").toEqual([]);
  });
});
