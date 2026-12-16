import {
  defineReferenceData,
  type ReferenceFields,
} from "../../../../src/data/reference/define.js";
import { captureChange } from "../../../../src/services/history/capture.js";
import { resolveSettingValues } from "../../../../src/services/settings/setting-resolution.js";

/**
 * The module's settings: what a lookup costs, in which currency, and who
 * answers it.
 *
 * A setting is a row every instance running the module needs, so it is
 * reference data: synced on install and on every upgrade. `converge` names the
 * fields the module owns and will correct (a label it reworded); `default`
 * names the ones it only fills in once (the value, which is the operator's
 * from then on).
 *
 * A setting is history-tracked. What the sync corrects on an upgrade is
 * recorded, as the core's own settings sync records it: a setting changed
 * quietly is a change nobody can be asked about. Writing a tracked table is a
 * decision the history guard wants on the record, and a project's is in
 * `test/projects/guard-entries.ts` (the guide's step 1).
 */

export const PRICE_KEY = "metered_lookup_price_minor";
export const CURRENCY_KEY = "metered_lookup_currency";
export const PROVIDER_KEY = "metered_lookup_provider";

const ROWS = [
  {
    key: PRICE_KEY,
    fields: {
      group: "metered_lookup",
      type: "NUMBER",
      label: "Price of one lookup (minor units; 0 is free)",
      value: 500,
    },
  },
  {
    key: CURRENCY_KEY,
    fields: {
      group: "metered_lookup",
      type: "TEXT",
      label: "Currency a lookup is charged in",
      value: "EUR",
    },
  },
  {
    key: PROVIDER_KEY,
    fields: {
      group: "metered_lookup",
      type: "TEXT",
      label: "Lookup provider (a provider's key)",
      value: "echo",
    },
  },
] as const;

export const lookupSettings = defineReferenceData({
  key: "metered-lookup.settings",
  owner: "metered_lookup",
  description: "What a lookup costs, the currency it is charged in, and the provider that answers.",
  since: "2.0.0",
  converge: ["group", "type", "label"],
  default: ["value"],
  rows: () => Promise.resolve(ROWS.map((row) => ({ key: row.key, fields: { ...row.fields } }))),
  store: {
    async read(tx, keys) {
      const rows = await tx.setting.findMany({ where: { key: { in: [...keys] } } });
      return new Map<string, ReferenceFields>(
        rows.map((row) => [
          row.key,
          { group: row.group, type: row.type, label: row.label, value: row.value },
        ]),
      );
    },
    async create(tx, row) {
      const fields = row.fields as {
        group: string;
        type: "NUMBER" | "TEXT";
        label: string;
        value: number | string;
      };
      await tx.setting.create({ data: { key: row.key, ...fields } });
    },
    async update(tx, key, fields) {
      const before = await tx.setting.findUnique({ where: { key } });
      const after = await tx.setting.update({ where: { key }, data: fields as never });
      await captureChange(tx, "setting", { before, after });
    },
  },
});

export interface LookupPricing {
  priceMinor: number;
  currencyCode: string;
  providerKey: string;
}

/**
 * The settings as the service uses them. A value that is not what its type
 * promises is read as the default: a setting an operator can type into must
 * not be able to make a lookup cost a negative amount.
 */
export async function readLookupPricing(): Promise<LookupPricing> {
  const values = await resolveSettingValues([PRICE_KEY, CURRENCY_KEY, PROVIDER_KEY]);
  const price = values.get(PRICE_KEY);
  const currency = values.get(CURRENCY_KEY);
  const provider = values.get(PROVIDER_KEY);
  return {
    priceMinor: typeof price === "number" && Number.isInteger(price) && price >= 0 ? price : 500,
    currencyCode: typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? currency : "EUR",
    providerKey: typeof provider === "string" && provider !== "" ? provider : "echo",
  };
}
