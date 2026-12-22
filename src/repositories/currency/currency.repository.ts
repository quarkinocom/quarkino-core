import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { RoundingMode, SymbolPosition } from "../../generated/prisma/enums.js";

/**
 * Persistence for currencies + their exchange-rate time series (M29 T29.1).
 *
 * Two invariants live here rather than in the service, because only a
 * transaction can hold them: **at most one default currency**, and a rate row is
 * **append-only** (a "new rate" is a new row with a later `effectiveAt`, never an
 * update — history is what makes an old order's conversion reproducible).
 */

export interface CurrencyWriteData {
  name?: string;
  symbol?: string;
  minorUnit?: number;
  symbolPosition?: SymbolPosition;
  decimalSeparator?: string | null;
  thousandSeparator?: string | null;
  roundingMode?: RoundingMode;
  isDefault?: boolean;
  isActive?: boolean;
  sortOrder?: number;
}

export type CurrencyRequired = CurrencyWriteData & { name: string; symbol: string };

const orderBy: Prisma.CurrencyOrderByWithRelationInput[] = [{ sortOrder: "asc" }, { code: "asc" }];

export function listCurrencies(activeOnly = false) {
  return prisma.currency.findMany({ where: activeOnly ? { isActive: true } : {}, orderBy });
}

/**
 * The paginated read behind `GET /admin/currencies` (#531). `listCurrencies`
 * stays unpaginated because the currency CONFIG, the money formatter and the
 * rate-refresh worker all need every active row — those are not list views.
 */
export async function listCurrenciesPage(
  {
    skip,
    take,
    filter,
    orderBy: sort,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.CurrencyWhereInput;
    orderBy?: Prisma.CurrencyOrderByWithRelationInput[];
  },
  activeOnly = false,
) {
  const where = { ...(filter ?? {}), ...(activeOnly ? { isActive: true } : {}) };
  const [rows, total] = await prisma.$transaction([
    prisma.currency.findMany({ where, orderBy: sort ?? orderBy, skip, take }),
    prisma.currency.count({ where }),
  ]);
  return { rows, total };
}

export function findCurrency(code: string) {
  return prisma.currency.findUnique({ where: { code } });
}

export function findDefaultCurrency() {
  return prisma.currency.findFirst({ where: { isDefault: true }, orderBy });
}

function toWrite(data: CurrencyWriteData) {
  return {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.symbol !== undefined ? { symbol: data.symbol } : {}),
    ...(data.minorUnit !== undefined ? { minorUnit: data.minorUnit } : {}),
    ...(data.symbolPosition !== undefined ? { symbolPosition: data.symbolPosition } : {}),
    ...(data.decimalSeparator !== undefined ? { decimalSeparator: data.decimalSeparator } : {}),
    ...(data.thousandSeparator !== undefined ? { thousandSeparator: data.thousandSeparator } : {}),
    ...(data.roundingMode !== undefined ? { roundingMode: data.roundingMode } : {}),
    ...(data.isDefault !== undefined ? { isDefault: data.isDefault } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
  };
}

/**
 * Create or update a currency. When the row is marked default, every other row
 * is demoted in the SAME transaction, so "exactly one default" can never be
 * observed as broken — not even by a concurrent reader.
 */
export async function upsertCurrency(code: string, data: CurrencyRequired) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.currency.updateMany({
        where: { isDefault: true, code: { not: code } },
        data: { isDefault: false },
      });
    }
    return tx.currency.upsert({
      where: { code },
      create: { code, name: data.name, symbol: data.symbol, ...toWrite(data) },
      update: toWrite(data),
    });
  });
}

/**
 * A plain create (F-460): the unique `code` refuses a second row, and the loser
 * of a race gets the unique violation instead of overwriting the winner.
 */
export async function insertCurrency(code: string, data: CurrencyRequired) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.currency.updateMany({
        where: { isDefault: true, code: { not: code } },
        data: { isDefault: false },
      });
    }
    return tx.currency.create({
      data: { code, name: data.name, symbol: data.symbol, ...toWrite(data) },
    });
  });
}

export async function updateCurrency(code: string, data: CurrencyWriteData) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.currency.updateMany({
        where: { isDefault: true, code: { not: code } },
        data: { isDefault: false },
      });
    }
    return tx.currency.update({ where: { code }, data: toWrite(data) });
  });
}

export function deleteCurrency(code: string) {
  return prisma.currency.delete({ where: { code } });
}

export interface ExchangeRateInput {
  fromCode: string;
  toCode: string;
  /** Units of `toCode` per 1 unit of `fromCode`, in major units. */
  rate: string;
  effectiveAt?: Date;
  source?: string;
}

/** Append a rate observation. Never mutates an existing row (see the note above). */
export function createExchangeRate(input: ExchangeRateInput) {
  return prisma.exchangeRate.create({
    data: {
      fromCode: input.fromCode,
      toCode: input.toCode,
      rate: new Prisma.Decimal(input.rate),
      effectiveAt: input.effectiveAt ?? new Date(),
      ...(input.source !== undefined ? { source: input.source } : {}),
    },
  });
}

/** The newest rate for a pair that is already in effect at `at` (null if none). */
export function findLatestExchangeRate(fromCode: string, toCode: string, at: Date) {
  return prisma.exchangeRate.findFirst({
    where: { fromCode, toCode, effectiveAt: { lte: at } },
    orderBy: [{ effectiveAt: "desc" }, { createdAt: "desc" }],
  });
}

/** Rate history for a pair, newest first (admin surface + staleness checks). */
/**
 * The paginated read behind `GET /admin/currencies/:code/rates` (#531).
 *
 * This replaced a reader that capped at 50 rows and returned no `total`, so a
 * caller could never tell a 50-row history from a 5000-row one. Rate history
 * grows once per currency per refresh and is the fastest-growing table here.
 */
export async function listExchangeRatesPage(
  fromCode: string,
  toCode: string | undefined,
  {
    skip,
    take,
    filter,
    orderBy: sort,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.ExchangeRateWhereInput;
    orderBy?: Prisma.ExchangeRateOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), fromCode, ...(toCode ? { toCode } : {}) };
  const [rows, total] = await prisma.$transaction([
    prisma.exchangeRate.findMany({
      where,
      orderBy: sort ?? [{ effectiveAt: "desc" }],
      skip,
      take,
    }),
    prisma.exchangeRate.count({ where }),
  ]);
  return { rows, total };
}

/** Whether any rate row references a currency — the deactivation guard's input. */
export function countRatesForCurrency(code: string) {
  return prisma.exchangeRate.count({ where: { OR: [{ fromCode: code }, { toCode: code }] } });
}
