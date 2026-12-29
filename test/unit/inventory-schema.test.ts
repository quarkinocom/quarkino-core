import { describe, expect, it } from "vitest";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * The no-float rule, enforced against the schema (M38 T38.1a AC3 + AC6, D38.1).
 *
 * The Quark precedent this milestone studied keeps `market_inventory_logs.alter`
 * in `float(15,2)`, and `fee`, `price`, `equivalent_fee` and `market_units.ratio`
 * with it. A stock ledger whose balance is a sum of floats cannot reconcile
 * exactly, and reconciling exactly is the only thing a ledger is for — so this
 * is the one decision from the precedent the milestone most firmly refuses.
 *
 * It is a TEST rather than a review note for the reason the rest of this
 * codebase's registries are tests: a rule nobody can run stops being true
 * quietly. `Float` never appearing today is what makes this cheap to keep; the
 * first person to type it finds out here rather than in a stocktake.
 */

const SCHEMA = SCHEMA_DIR;
const source = readSchemaSources(SCHEMA);

interface SchemaField {
  model: string;
  name: string;
  /** The declared scalar or relation type, with `?` / `[]` stripped. */
  type: string;
  line: string;
}

/**
 * Every field of every model, flattened. Deliberately a small regex parse of
 * the file rather than Prisma's own DMMF: the point is to police the SOURCE a
 * developer edits, including a field the client has not been regenerated for.
 */
function schemaFields(): SchemaField[] {
  const fields: SchemaField[] = [];
  let model: string | null = null;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    const opens = /^model\s+(\w+)\s*\{/.exec(line);
    if (opens) {
      model = opens[1]!;
      continue;
    }
    if (line === "}") {
      model = null;
      continue;
    }
    if (!model || line.startsWith("//") || line.startsWith("///") || line.startsWith("@@"))
      continue;
    const field = /^(\w+)\s+(\w+)(\[\])?(\?)?/.exec(line);
    if (!field) continue;
    fields.push({ model, name: field[1]!, type: field[2]!, line });
  }
  return fields;
}

const FIELDS = schemaFields();

/**
 * Fields allowed to be `Decimal`, each because it is a RATIO, a RATE or a
 * MEASUREMENT — never a count and never money. The distinction is the whole of
 * D38.1: a ratio has to be exact under multiplication, a quantity has to be
 * exact under ADDITION, and only the second is what an integer guarantees for
 * free.
 *
 * The measurement category was added by M54 and is genuinely a third one rather
 * than a ratio described loosely. A latitude is a position on a sphere: there is
 * no smallest meaningful increment to count in, so the integer-minor-unit answer
 * that money and stock take has nothing to be denominated in. Nothing in this
 * codebase adds two coordinates together, which is the arithmetic the rule
 * exists to protect. `Decimal(9, 6)` is the ordinary choice for it — six
 * fractional digits is roughly a tenth of a metre — and it is declared here
 * rather than waved through so that the next `Decimal` still has to argue.
 */
const DECIMAL_ALLOWED: readonly `${string}.${string}`[] = [
  "ExchangeRate.rate",
  "WalletLedgerEntry.exchangeRate",
  "UnitOfMeasure.ratioToBase",
  // A focal point is a FRACTION OF THE IMAGE — 0.5 means "half way across",
  // whatever the image's pixel dimensions are and whatever size a rendition is
  // regenerated at (M60 D60.4). It multiplies a width; it never counts
  // anything and is never added to another one. It is `Decimal` rather than
  // `Float` for the reason the Float rule is absolute: not because eight
  // decimal places of a hotspot matter — they do not, a nine-point gravity
  // cannot tell two of them apart — but because a per-field judgement about
  // which floats are "safe enough" is exactly what that rule exists to stop
  // anybody having to make.
  "Asset.focalX",
  "Asset.focalY",
  // Measurements, not ratios — see the note above. Nullable by T54.2 AC 4,
  // because a place whose coordinates nobody has must still be seedable.
  "Division.latitude",
  "Division.longitude",
  // The exchange rate a COST was converted at, stored beside the id of the row
  // it came from (M67 T67.1, D67.2). Exactly `ExchangeRate.rate`'s category —
  // it is that number, copied onto the cost so the arithmetic stays checkable
  // when the rate row is gone and so an operator's one-off override has
  // somewhere to live that is not the shop's general rate. It multiplies a
  // minor-unit integer and is never added to another rate.
  "StockMovement.costRateApplied",
  "InventoryItem.acquisitionRateApplied",
];

/** Field names that mean "how many", whatever model they are on. */
const QUANTITY_NAME = /^(quantity|qty)$|[Qq]uantity$/;

describe("inventory schema rules (M38 T38.1a, D38.1)", () => {
  it("parses a real schema, so the rules below are not vacuous", () => {
    expect(FIELDS.length).toBeGreaterThan(500);
    expect(FIELDS.some((f) => f.model === "UnitOfMeasure" && f.name === "ratioToBase")).toBe(true);
    expect(FIELDS.some((f) => f.model === "Entry" && f.name === "title")).toBe(true);
  });

  it("no field anywhere is a Float (AC3)", () => {
    // A point on the map (#66): degrees, neither money nor a count, and never summed.
    const POINT = new Set(["Address.latitude", "Address.longitude"]);
    const floats = FIELDS.filter((f) => f.type === "Float")
      .map((f) => `${f.model}.${f.name}`)
      .filter((name) => !POINT.has(name));
    expect(
      floats,
      "A float cannot hold money or stock exactly. Money is integer minor units " +
        "and quantity is an integer in the unit's declared increment (D38.1); a " +
        "ratio that genuinely needs fractions is `Decimal`, and goes on the " +
        "allow-list in this file with the reason it is a ratio and not a count:\n  " +
        floats.join("\n  "),
    ).toEqual([]);
  });

  it("every quantity field is an Int counting the unit's smallest increment (AC6)", () => {
    const wrong = FIELDS.filter(
      (f) =>
        QUANTITY_NAME.test(f.name) &&
        f.type !== "Int" &&
        // A Boolean whose name mentions quantity is a FLAG about counting, not
        // a count — `ProductUnit.tracksQuantity` says whether the unit is
        // counted at all. It cannot hold a fraction, which is the whole thing
        // this rule exists to prevent, so excluding it costs the rule nothing.
        f.type !== "Boolean",
    ).map((f) => `${f.model}.${f.name}: ${f.type}`);
    expect(
      wrong,
      "A quantity is an integer count of its unit's smallest declared increment " +
        "(D38.1). 0.5 kg under a unit declaring three decimals is the integer 500 " +
        "— not 0.5, and not a Decimal object every arithmetic site downstream has " +
        "to remember not to add with `+`:\n  " +
        wrong.join("\n  "),
    ).toEqual([]);
  });

  it("Decimal is used only for declared ratios, never for a count (AC6)", () => {
    const decimals = FIELDS.filter((f) => f.type === "Decimal").map((f) => `${f.model}.${f.name}`);
    const unlisted = decimals.filter((d) => !DECIMAL_ALLOWED.includes(d as `${string}.${string}`));
    expect(
      unlisted,
      "`Decimal` is permitted for a ratio and forbidden for a quantity. If this " +
        "field is genuinely a scale factor, add it to DECIMAL_ALLOWED with the " +
        "reason; if it counts something, it is an Int:\n  " +
        unlisted.join("\n  "),
    ).toEqual([]);
    // The allow-list must not outlive the fields it excuses, or it becomes a
    // place stale permissions accumulate unread.
    expect(DECIMAL_ALLOWED.filter((a) => !decimals.includes(a))).toEqual([]);
  });

  it("options come from the field registry, not a bespoke attribute table (T38.1c AC3)", () => {
    // The shape a catalog reaches for by default, and the one M35 exists to
    // make unnecessary: a private option vocabulary only the catalog can read,
    // with its own validation, its own admin control and its own translations.
    // A variant axis here is a CONTENT FIELD whose config says
    // `variantOption: true`, so it is the same `select` every other surface
    // already validates.
    const models = [...source.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]!);
    const bespoke = models.filter((m) =>
      /^(Product)?(Option|Attribute|Variant)(Value|Definition|Group|Set)?$/.test(m),
    );
    expect(
      bespoke,
      "A product option is a content field with `variantOption: true` in its " +
        "config (see services/inventory/options.ts). A table here means a " +
        "second field system that only the catalog can read:\n  " +
        bespoke.join("\n  "),
    ).toEqual([]);
    // And the option values live on the unit itself, as one jsonb column.
    expect(FIELDS.some((f) => f.model === "ProductUnit" && f.name === "optionValues")).toBe(true);
  });

  it("the unit's own ratio is an exact decimal with a declared scale", () => {
    const ratio = FIELDS.find((f) => f.model === "UnitOfMeasure" && f.name === "ratioToBase");
    expect(ratio?.type).toBe("Decimal");
    // Without `@db.Decimal(p,s)` Prisma picks its own precision, and a ratio
    // whose scale nobody declared is a ratio nobody can reason about.
    expect(ratio?.line).toContain("@db.Decimal(24, 12)");
  });
});
