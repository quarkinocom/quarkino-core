import type { RoundingMode, SymbolPosition } from "../../generated/prisma/enums.js";
import {
  countRatesForCurrency,
  findCurrency,
  listCurrenciesPage,
  listExchangeRatesPage,
} from "../../repositories/currency/currency.repository.js";
import { toMoneyCurrency, type CurrencyAdminDTO } from "../../models/currency/currency.mappers.js";
import { localizeCurrencies as localize } from "./currency-names.service.js";
import { countedUses, currencyUsesOf } from "./uses/registry.js";
import {
  bustCurrencyCache,
  editCurrency,
  recordExchangeRate,
  createCurrency,
} from "./currency.service.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import {
  currencyListContract,
  exchangeRateListContract,
} from "../../models/currency/currency.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Currency administration (M29 T29.5). Adding, editing and (de)activating the
 * currencies an instance trades in, plus recording exchange rates.
 *
 * Two deliberate absences:
 *   - **there is no delete.** A currency can be referenced by an order placed
 *     years ago; removing the row would make that order unreadable. Currencies
 *     are deactivated, never destroyed.
 *   - **rates are never edited.** A "new rate" is a new observation with a later
 *     `effectiveAt`, so what an old order was converted at stays reproducible.
 *
 * The kernel's since M76 T76.2 (IDEA-76.4), with the currencies: it runs with
 * commerce off. What stored data depends on a currency is each unit's to say
 * (`currencyUses`), and every known unit is asked, enabled or not.
 */

const CODE_RE = /^[A-Z]{3}$/;
const MAX_MINOR_UNIT = 8;

export interface CurrencyWriteBody {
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

function assertCode(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (!CODE_RE.test(normalized)) {
    throw new ValidationError(
      { code: "currency.invalid_code" },
      { messageKey: "validation.failed" },
    );
  }
  return normalized;
}

/** The default is an active currency; the refusal names the field that asks for it (F-459). */
function assertDefaultIsActive(isDefault: boolean | undefined, isActive: boolean): void {
  if (isDefault === true && !isActive) {
    throw new ValidationError(
      { isDefault: "currency.default_must_be_active" },
      { messageKey: "validation.failed" },
    );
  }
}

function assertMinorUnit(minorUnit: number | undefined): void {
  if (minorUnit === undefined) return;
  if (!Number.isInteger(minorUnit) || minorUnit < 0 || minorUnit > MAX_MINOR_UNIT) {
    throw new ValidationError(
      { minorUnit: "currency.invalid_minor_unit" },
      { messageKey: "validation.failed" },
    );
  }
}

export async function listCurrenciesForAdmin(
  query: ListQueryInput = {},
  locale = "en",
): Promise<{ currencies: CurrencyAdminDTO[]; total: number; page: number; pageSize: number }> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = currencyListContract.resolve(query, dateContext);
  const { rows, total } = await listCurrenciesPage(
    { filter: where, orderBy, skip: page.skip, take: page.take },
    false,
  );
  return { currencies: await localize(rows, locale), ...pageMeta(total, page) };
}

export async function getCurrencyForAdmin(code: string, locale = "en"): Promise<CurrencyAdminDTO> {
  const row = await findCurrency(assertCode(code));
  if (!row) throw new NotFoundError({ messageKey: "currency.not_found", params: { code } });
  return (await localize([row], locale))[0]!;
}

/**
 * Whether a unique violation is the one default's index: another currency was
 * made the default at the same moment (#348).
 */
function lostTheDefault(error: unknown): boolean {
  if (!isUniqueViolation(error)) return false;
  const { meta } = error as { meta?: unknown };
  const target = JSON.stringify(meta ?? "");
  return target.includes("one_default") || target.includes("is_default");
}

/** Create (or replace) a currency. Adding one is data — never a migration. */
export async function createCurrencyForAdmin(
  code: string,
  body: CurrencyWriteBody & { name: string; symbol: string },
  locale = "en",
): Promise<CurrencyAdminDTO> {
  const normalized = assertCode(code);
  assertMinorUnit(body.minorUnit);
  if (await findCurrency(normalized)) {
    throw new ConflictError({
      messageKey: "currency.already_exists",
      params: { code: normalized },
    });
  }
  // A default currency is one that can be priced in: an inactive one is looked
  // for nowhere, and the instance would have none (F-459). `isActive` is true
  // unless the request says otherwise.
  assertDefaultIsActive(body.isDefault, body.isActive ?? true);
  let row;
  try {
    row = await createCurrency(normalized, body);
  } catch (error) {
    if (lostTheDefault(error)) {
      throw new ConflictError({ messageKey: "currency.default_changed" });
    }
    // Lost a race to another create of the same code: the winner's row stands
    // and this one is told so, as the look above would have (F-460).
    if (isUniqueViolation(error)) {
      throw new ConflictError({
        messageKey: "currency.already_exists",
        params: { code: normalized },
      });
    }
    throw error;
  }
  return (await localize([row], locale))[0]!;
}

/**
 * Update a currency. Deactivating one is refused while anything still depends on
 * it — with the blockers named, so the admin knows what to change first.
 */
export async function updateCurrencyForAdmin(
  code: string,
  body: CurrencyWriteBody,
  locale = "en",
): Promise<CurrencyAdminDTO> {
  const normalized = assertCode(code);
  const existing = await findCurrency(normalized);
  if (!existing) {
    throw new NotFoundError({ messageKey: "currency.not_found", params: { code: normalized } });
  }
  assertMinorUnit(body.minorUnit);
  // Only a request that makes it the default: deactivating the current default
  // keeps its own, older refusal below (409, `currency.in_use`).
  if (body.isDefault === true) {
    assertDefaultIsActive(true, body.isActive === undefined ? existing.isActive : body.isActive);
  }

  if (body.isDefault === false && existing.isDefault) {
    // Clearing the default without naming a successor would leave the instance
    // with no currency to price in.
    throw new ConflictError({ messageKey: "currency.default_required" });
  }
  if (body.isActive === false && existing.isActive) {
    // What the instance itself needs, then what every known unit's data holds
    // in it (`currencyUses`, M76 T76.2), a disabled module's included.
    const uses = countedUses([
      ...(existing.isDefault ? ["default"] : []),
      ...(await currencyUsesOf(normalized, "deactivate")),
    ]);
    if (uses.length > 0) {
      throw new ConflictError({
        messageKey: "currency.in_use",
        params: { code: normalized },
        terms: {
          blockers: uses.map(({ use, count }) => ({
            key: `currency.use.${use}`,
            params: { count },
          })),
        },
        details: { uses },
      });
    }
  }
  // A currency's minor unit decides what its stored integers MEAN; changing it
  // after money exists in it would silently rescale every amount by 10^n. The
  // money may be a disabled module's, which finds it rescaled when it returns.
  if (body.minorUnit !== undefined && body.minorUnit !== existing.minorUnit) {
    const used = await currencyUsesOf(normalized, "minorUnit");
    if (used.length > 0) {
      // The refusal's text is unchanged; what holds the amounts travels with it,
      // named as a deactivation names it (#1331).
      throw new ConflictError({
        messageKey: "currency.minor_unit_locked",
        params: { code: normalized, blockers: used.join(", ") },
      });
    }
  }

  let row;
  try {
    row = await editCurrency(normalized, body);
  } catch (error) {
    if (lostTheDefault(error)) {
      throw new ConflictError({ messageKey: "currency.default_changed" });
    }
    throw error;
  }
  return (await localize([row], locale))[0]!;
}

export interface RateWriteBody {
  toCode: string;
  /** Units of `toCode` per 1 unit of the base, in major units. */
  rate: string;
  effectiveAt?: string;
}

/**
 * A rate the column stores as given, or null (F-149).
 *
 * `exchange_rates.rate` is Decimal(24,10): ten places and fourteen integer
 * digits. `Number(rate) > 0` admitted `1e-20`, which the column rounds to 0 and
 * every conversion then multiplies by, and `1e20`, which overflows it. So a
 * rate is a plain positive decimal, non-zero once rounded to ten places, with
 * at most fourteen digits before the point.
 */
const PLAIN_DECIMAL = /^\d+(\.\d+)?$/;
const RATE_SCALE = 10;
const RATE_INTEGER_LIMIT = new Prisma.Decimal(10).pow(14);

export function storableRate(rate: string): string | null {
  if (!PLAIN_DECIMAL.test(rate)) return null;
  const rounded = new Prisma.Decimal(rate).toDecimalPlaces(
    RATE_SCALE,
    Prisma.Decimal.ROUND_HALF_UP,
  );
  if (rounded.isZero() || rounded.gte(RATE_INTEGER_LIMIT)) return null;
  return rounded.toFixed();
}

/** Record a manual rate observation (append-only). */
export async function createRateForAdmin(fromCode: string, body: RateWriteBody) {
  const from = assertCode(fromCode);
  const to = assertCode(body.toCode);
  if (from === to) {
    throw new ValidationError(
      { toCode: "currency.rate_same_pair" },
      { messageKey: "validation.failed" },
    );
  }
  for (const code of [from, to]) {
    if (!(await findCurrency(code))) {
      throw new NotFoundError({ messageKey: "currency.not_found", params: { code } });
    }
  }
  const rate = storableRate(body.rate);
  if (rate === null) {
    throw new ValidationError(
      { rate: "currency.invalid_rate" },
      { messageKey: "validation.failed" },
    );
  }
  const effectiveAt = body.effectiveAt ? new Date(body.effectiveAt) : new Date();
  if (Number.isNaN(effectiveAt.getTime())) {
    throw new ValidationError(
      { effectiveAt: "currency.invalid_effective_at" },
      { messageKey: "validation.failed" },
    );
  }
  return recordExchangeRate({ fromCode: from, toCode: to, rate, effectiveAt });
}

/** Rate history for a base currency, newest first. */
export async function listRatesForAdmin(
  fromCode: string,
  toCode?: string,
  query: ListQueryInput = {},
) {
  const from = assertCode(fromCode);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = exchangeRateListContract.resolve(query, dateContext);
  const { rows, total } = await listExchangeRatesPage(
    from,
    toCode ? assertCode(toCode) : undefined,
    { filter: where, orderBy, skip: page.skip, take: page.take },
  );
  return {
    rates: rows.map((r) => ({
      id: r.id,
      fromCode: r.fromCode,
      toCode: r.toCode,
      rate: r.rate.toString(),
      effectiveAt: r.effectiveAt.toISOString(),
      source: r.source,
    })),
    ...pageMeta(total, page),
  };
}

export { bustCurrencyCache, countRatesForCurrency, toMoneyCurrency };
