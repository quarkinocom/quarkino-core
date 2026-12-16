import { describe, expect, it } from "vitest";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * The price-history table, asserted over the schema rather than over a
 * database (M55 T55.1a, #556).
 *
 * ## Why any of this is a test
 *
 * Three of `EntryPriceHistory`'s properties are decisions somebody could undo
 * by accident, and none of them fails anything when undone:
 *
 *  - **Money is integer minor units.** A `Float` or a `Decimal` here would not
 *    break a single test; it would quietly make every bar wrong in the last
 *    place, which is the failure nobody notices until an accountant does.
 *  - **The excluded dimensions are excluded on purpose** (D-1). `price_list_id`
 *    and `product_unit_id` are the two columns a later contributor would add
 *    without asking, and a half-populated dimension is worse than an absent
 *    one: it makes a chart that is right for some rows.
 *  - **It references only the entry and the currency.** A third foreign key
 *    is a dependency no fold needs, and the table is written on every price
 *    change.
 *
 * The migration's own checks (its timestamp inside the lane's block, and
 * that it altered no neighbouring table) went with the file at the squash
 * (M73 T73.6, D73.6): they were lane hygiene for a merge, not a property of
 * the schema.
 *
 * The list of columns is read out of `schema.prisma`, never typed here, on the
 * rule the harness already follows: only the schema is entitled to make a claim
 * about the schema.
 */

const SCHEMA = readSchemaSources();

/** The body of one model block, or null when the model is not declared. */
function modelBody(name: string): string | null {
  const start = SCHEMA.indexOf(`\nmodel ${name} {`);
  if (start === -1) return null;
  const end = SCHEMA.indexOf("\n}", start);
  return SCHEMA.slice(start, end);
}

const BODY = modelBody("EntryPriceHistory");

/** Field lines only — comments, attributes and blank lines dropped. */
function fields(body: string): { name: string; type: string }[] {
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("///"))
    .filter((line) => !line.startsWith("@@") && !line.startsWith("model "))
    .map((line) => line.split(/\s+/))
    .filter((parts) => parts.length >= 2 && /^[a-z][A-Za-z0-9]*$/.test(parts[0]!))
    .map((parts) => ({ name: parts[0]!, type: parts[1]! }));
}

describe("M55 T55.1a — the price-history model is declared as decided", () => {
  it("exists at all", () => {
    expect(BODY, "`EntryPriceHistory` is not declared in prisma/schema/").not.toBeNull();
  });

  it("carries both OHLC sets, the sample count and the observation window (AC2)", () => {
    const declared = new Set(fields(BODY!).map((f) => f.name));
    const required = [
      "listOpenMinor",
      "listHighMinor",
      "listLowMinor",
      "listCloseMinor",
      "effectiveOpenMinor",
      "effectiveHighMinor",
      "effectiveLowMinor",
      "effectiveCloseMinor",
      "samples",
      "firstObservedAt",
      "lastObservedAt",
    ];
    const missing = required.filter((name) => !declared.has(name));
    expect(missing, `a bar cannot be drawn without these:\n  ${missing.join("\n  ")}`).toEqual([]);
  });

  it("states every money figure in integer minor units, and none as a float (AC2)", () => {
    // The check is over the TYPE, not over the name, because a `Float` called
    // `listHighMinor` is exactly the mistake being guarded against.
    const money = fields(BODY!).filter((f) => f.name.endsWith("Minor"));
    expect(money.length, "no money columns found — the field parser has drifted").toBeGreaterThan(
      7,
    );
    const wrong = money.filter((f) => f.type !== "Int");
    expect(
      wrong,
      `money is integer minor units here, never a float or a decimal:\n  ${wrong
        .map((f) => `${f.name}: ${f.type}`)
        .join("\n  ")}`,
    ).toEqual([]);
  });

  it("has no price-list and no product-unit dimension (AC3)", () => {
    // D-1 excluded both. This is the assertion that keeps the exclusion a
    // decision rather than an oversight somebody helpfully corrects: adding
    // either column is fine, and it is a migration and a conversation, not a
    // field somebody drops in beside the others.
    const declared = new Set(fields(BODY!).map((f) => f.name));
    expect(declared.has("priceListId"), "D-1 excluded the price-list dimension from v1").toBe(
      false,
    );
    expect(declared.has("productUnitId"), "D-1 excluded the per-unit dimension from v1").toBe(
      false,
    );
  });

  it("is unique on entry, currency and day, which is what makes the fold an upsert (AC1)", () => {
    expect(BODY).toContain("@@unique([entryId, currencyCode, day])");
  });

  it("cuts the day as a DATE rather than a timestamp (AC11 of T55.1b)", () => {
    // A `DateTime` without `@db.Date` would make "the same day" depend on the
    // instant it was written, and two writers on one day would produce two bars.
    expect(BODY).toMatch(/day\s+DateTime\s+@db\.Date/);
  });

  it("cascades from the entry rather than restricting it (AC10)", () => {
    expect(BODY).toContain("onDelete: Cascade");
  });
});

describe("M55 T55.1a — the table references only what it folds (AC8)", () => {
  it("relates to Entry and Currency, and to nothing else", () => {
    const related = BODY!
      .split("\n")
      .filter((line) => line.includes("@relation("))
      .map((line) => line.trim().split(/\s+/)[1]);
    expect(related.sort()).toEqual(["Currency", "Entry"]);
  });
});
