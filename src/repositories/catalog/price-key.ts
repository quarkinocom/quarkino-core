import { Prisma } from "../../generated/prisma/client.js";

/**
 * A price key read out of an entry's document, as an integer — or NULL when it
 * is not one (#1130).
 *
 * `(data->>'price_cents')::int` was the spelling, and four indexes evaluated it
 * on every write they admit. Two of them admit EVERY write of EVERY entry, so a
 * content type that happened to name a field `price_cents` and put "on request"
 * in it could never be saved: a read optimisation refusing an unrelated write,
 * with a 500.
 *
 * This expression is total. Up to nine digits, optionally signed, is what fits
 * an `int` without overflow and what the product type's own fields admit
 * (`integer: true, max: 999999999`); anything else is NULL, which every price
 * sort already puts last and every price filter already excludes.
 *
 * 🔴 The indexes are built on this EXACT expression
 * (`20260922160000_total_price_keys`), and the planner only uses an expression
 * index for a query that writes the same tree. `test/performance/` asserts both
 * price sorts and both price filters still read their index; a reader that went
 * back to the bare cast would fail there.
 */
export function intKeySql(key: "price_cents" | "compare_at_cents"): Prisma.Sql {
  return Prisma.raw(
    `(CASE WHEN data->>'${key}' ~ '^-?[0-9]{1,9}$' THEN (data->>'${key}')::int END)`,
  );
}
