import type { RoundingMode, SymbolPosition } from "../../generated/prisma/enums.js";

/**
 * What a currency row starts as, from its ISO 4217 code (M71 T71.4, D71.5).
 *
 * The install is told its base currency, never assumes one, so the row has to
 * be derived from the code. The derivation is the platform's own currency
 * data, not a table kept here:
 *
 * - **Minor unit.** ECMA-402's `CurrencyDigits` is where `Intl.NumberFormat`
 *   takes a currency's fraction digits from, and V8 answers it from ICU's copy
 *   of CLDR's `currencyData`. CLDR overrides ISO 4217 where practice differs:
 *   the rial is 2 in ISO and 0 in CLDR, and 0 is what the payment provider
 *   that settles it (`zarinpal.provider.ts`) already holds it at.
 * - **Name and symbol**, from CLDR in English, as every label the core ships:
 *   the panel translates, and an operator renames. The narrow symbol, so the
 *   euro is `€` rather than `EUR`, as the seed wrote it.
 * - **Rounding**: half-up, the seed's and the panel's default.
 *
 * A code the platform does not know is refused, loudly, rather than given a
 * guessed minor unit: every amount is stored as an integer of minor units, so
 * a wrong one misprices everything. `DECLARED` holds the codes in use that ISO
 * does not issue, each with its reason.
 *
 * ⚠️ The data comes with the runtime. A Node upgrade carries a new CLDR, and
 * CLDR does change a currency's digits now and then; the reference-data store
 * refuses to change a minor unit on a row that exists, and
 * `test/unit/currency-defaults.test.ts` pins the ones this code has met.
 *
 * In the money library rather than in commerce, because bootstrap refuses an
 * unknown base currency before any module's data is written (T71.6), and the
 * kernel imports no module (M76).
 */

export interface CurrencyDefaults {
  code: string;
  name: string;
  symbol: string;
  minorUnit: number;
  symbolPosition: SymbolPosition;
  roundingMode: RoundingMode;
}

/** Codes in use that ISO 4217 does not issue, so CLDR cannot describe them. */
const DECLARED: Readonly<Record<string, Omit<CurrencyDefaults, "code" | "roundingMode">>> = {
  // The toman: ten rials, the unit Iranian prices are quoted in, and one of
  // the two the rial gateway settles (`zarinpal.provider.ts`). No subdivision.
  IRT: { name: "Iranian Toman", symbol: "IRT", minorUnit: 0, symbolPosition: "BEFORE" },
};

const ISO_CODE = /^[A-Z]{3}$/;

export function currencyDefaults(code: string): CurrencyDefaults {
  const declared = DECLARED[code];
  if (declared) return { code, ...declared, roundingMode: "HALF_UP" };
  if (!ISO_CODE.test(code) || !Intl.supportedValuesOf("currency").includes(code)) {
    throw new Error(
      `The base currency "${code}" is not a currency this runtime knows. Use an ISO 4217 code ` +
        "(EUR, USD, IRR, …): its minor unit decides how every amount is stored.",
    );
  }
  const format = new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
    currencyDisplay: "narrowSymbol",
  });
  const parts = format.formatToParts(1);
  const at = (type: string) => parts.findIndex((part) => part.type === type);
  return {
    code,
    name: new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? code,
    symbol: parts[at("currency")]?.value ?? code,
    minorUnit: format.resolvedOptions().maximumFractionDigits ?? 2,
    symbolPosition: at("currency") < at("integer") ? "BEFORE" : "AFTER",
    roundingMode: "HALF_UP",
  };
}
