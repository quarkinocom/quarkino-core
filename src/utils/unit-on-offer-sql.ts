import { Prisma } from "../generated/prisma/client.js";

/**
 * Whether a unit's stock is on offer, as SQL over a `product_units` row
 * aliased `alias` (F-458): its availability says `in_stock` AND it is above its
 * stop-sell threshold. A unit at or under the threshold refuses the sale
 * (`moveUnitAvailability`), so a card, a variant or a filter that said
 * "in stock" from the availability alone offered what the cart then refused.
 */
export function unitOnOfferSql(alias: string): Prisma.Sql {
  const unit = Prisma.raw(`"${alias}"`);
  return Prisma.sql`(${unit}."availability" = 'in_stock'
    AND (${unit}."stop_sell_threshold" IS NULL OR ${unit}."quantity" > ${unit}."stop_sell_threshold"))`;
}

/**
 * The availability a reader is told for a unit: the stored one, except that an
 * `in_stock` unit at or under its stop-sell threshold reads `sold`.
 */
export function offeredAvailability(unit: {
  availability: string;
  quantity: number;
  stopSellThreshold: number | null;
}): string {
  return unit.availability === "in_stock" &&
    unit.stopSellThreshold !== null &&
    unit.quantity <= unit.stopSellThreshold
    ? "sold"
    : unit.availability;
}
