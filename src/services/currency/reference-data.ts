import { defineReferenceData, type ReferenceStore } from "../../data/reference/define.js";
import { fieldsHash, readLedger } from "../../data/reference/ledger.js";
import { tableStore } from "../../data/reference/stores.js";
import { currencyDefaults } from "../../lib/money/currency-defaults.js";

/**
 * The base currency, the one the install was told (M71 T71.4, D71.5), never a
 * literal. An instance ships with exactly one currency; a second one is an
 * operator's act. Everything about the row is a default: an operator who
 * renamed the symbol, changed the rounding or made another currency the
 * default keeps it.
 *
 * The kernel's since M76 T76.2 (IDEA-76.4, #1315), as the currencies are: an
 * instance without commerce converts a metered spend and lists its currency
 * in `/config`. Its key keeps the `commerce.` it shipped with: a key is what
 * the ledger stores (`reference_data_ledger.definition`), and nothing requires
 * one to name its owner.
 */

const SINCE = "1.0.0";
const BASE_CURRENCY = "commerce.base-currency";

const CURRENCY_FIELDS = [
  "name",
  "symbol",
  "minorUnit",
  "symbolPosition",
  "roundingMode",
  "isDefault",
  "isActive",
  "sortOrder",
];

const currencyTable = tableStore({
  table: (tx) => tx.currency,
  keyColumn: "code",
  fields: CURRENCY_FIELDS,
});

const currencyStore: ReferenceStore = {
  ...currencyTable,
  /**
   * Exactly one currency is the default (the schema's rule), so a new base
   * currency meets the one that is the default already. That one gives way
   * only when the sync made it the default and nobody has touched it since:
   * the reference data was synced before bootstrap chose the currency. A
   * default an operator chose, or one that was there before the ledger,
   * stands, and the new row is created beside it, not as the default.
   */
  async create(tx, row) {
    const current = await tx.currency.findFirst({
      where: { isDefault: true, code: { not: row.key } },
      select: { code: true },
    });
    if (current && row.fields.isDefault === true) {
      const written = (await readLedger(tx, BASE_CURRENCY)).get(current.code)?.hash;
      const now = (await currencyTable.read(tx, [current.code])).get(current.code)!;
      if (written != null && written === fieldsHash(now, CURRENCY_FIELDS)) {
        await tx.currency.update({ where: { code: current.code }, data: { isDefault: false } });
      } else {
        await currencyTable.create(tx, {
          key: row.key,
          fields: { ...row.fields, isDefault: false },
        });
        return;
      }
    }
    await currencyTable.create(tx, row);
  },
  async update(tx, key, fields) {
    // Every amount is an integer of minor units, so a changed minor unit is a
    // repricing of everything already stored: a migration's decision, with the
    // amounts rewritten beside it, never a newer default quietly applied.
    if ("minorUnit" in fields) {
      throw new Error(
        `Currency ${key}'s minor unit would change to ${String(fields.minorUnit)}. Amounts are ` +
          "stored in minor units, so this is a data migration, not a sync.",
      );
    }
    await currencyTable.update(tx, key, fields);
  },
};

export const baseCurrency = defineReferenceData({
  key: BASE_CURRENCY,
  owner: "kernel",
  description: "The currency the install was given, as the instance's default.",
  since: SINCE,
  converge: [],
  default: CURRENCY_FIELDS,
  rows: (context) => {
    const { code, ...defaults } = currencyDefaults(context.baseCurrency);
    return [
      {
        key: code,
        fields: { ...defaults, isDefault: true, isActive: true, sortOrder: 0 },
      },
    ];
  },
  store: currencyStore,
});
