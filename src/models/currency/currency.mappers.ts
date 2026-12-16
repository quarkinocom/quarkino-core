import type { Currency } from "../../generated/prisma/client.js";
import type { MoneyCurrency } from "../../lib/money/money.js";

/**
 * Shapes for a `Currency` row (M29 T29.1): the arithmetic projection the money
 * layer consumes, and the public projection the storefront may see. The two are
 * separate on purpose — a public reader gets what it needs to RENDER an amount
 * and nothing about how the instance is configured.
 */

/** The projection `Money` operates on (code + minor unit + presentation). */
export function toMoneyCurrency(row: Currency): MoneyCurrency {
  return {
    code: row.code,
    minorUnit: row.minorUnit,
    symbol: row.symbol,
    symbolPosition: row.symbolPosition,
    decimalSeparator: row.decimalSeparator,
    thousandSeparator: row.thousandSeparator,
    roundingMode: row.roundingMode,
  };
}

export interface CurrencyPublicDTO {
  code: string;
  name: string;
  symbol: string;
  minorUnit: number;
  symbolPosition: "BEFORE" | "AFTER";
}

/** What a storefront may read — never `isDefault`/`isActive`/rounding internals. */
export function toCurrencyPublicDTO(row: Currency, name = row.name): CurrencyPublicDTO {
  return {
    code: row.code,
    name,
    symbol: row.symbol,
    minorUnit: row.minorUnit,
    symbolPosition: row.symbolPosition,
  };
}

export interface CurrencyAdminDTO extends CurrencyPublicDTO {
  decimalSeparator: string | null;
  thousandSeparator: string | null;
  roundingMode: Currency["roundingMode"];
  isDefault: boolean;
  isActive: boolean;
  sortOrder: number;
}

export function toCurrencyAdminDTO(row: Currency, name = row.name): CurrencyAdminDTO {
  return {
    ...toCurrencyPublicDTO(row, name),
    decimalSeparator: row.decimalSeparator,
    thousandSeparator: row.thousandSeparator,
    roundingMode: row.roundingMode,
    isDefault: row.isDefault,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
  };
}
