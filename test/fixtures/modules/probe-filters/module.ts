import { defineModule } from "../../../../src/modules/define.js";
import { defineCatalogue } from "../../../../src/i18n/catalogue.js";
import {
  CART_LINE_VALIDATE,
  PRICE_ADJUST,
} from "../../../../src/modules/commerce/public/filter-points.js";
import { ENTRY_BEFORE_PUBLISH } from "../../../../src/modules/content/public/filter-points.js";
import { defineValueFilter } from "../../../../src/services/value-filters/define.js";
import { ERROR_KEYS } from "./error-keys.generated.js";

/**
 * A module outside the core with a handler on each of the three value-filter
 * points (M76 T76.4), held to its contract in
 * `test/contract/value-filter-slots.test.ts`.
 *
 * Two of its handlers refuse, and the core throws the refusal under the key
 * the handler returned. No scan can read that key at the throw, which is the
 * core's, so the module lists both in `error-keys.declared.ts` and they are in
 * its own `error-keys.generated.ts` (#1419): an instance that runs it publishes
 * them, and `expectError` accepts its refusals.
 */
export const ONE_PER_CART = "probe_filters.one_per_cart";
export const NEEDS_SUMMARY = "probe_filters.needs_summary";

export const probeFilters = defineModule({
  id: "probe_filters",
  label: "Probe filters",
  description:
    "A tenth off products, one piece per cart, and no article published without a summary.",
  dependsOn: ["content", "commerce"],
  errorKeys: ERROR_KEYS,
  contributes: {
    valueFilters: [
      defineValueFilter(PRICE_ADJUST, {
        key: "probe_filters.tenth-off",
        order: 10,
        apply: (amounts, context) =>
          context.typeKey === "product"
            ? { ...amounts, amountMinor: Math.round(amounts.amountMinor * 0.9) }
            : amounts,
      }),
      defineValueFilter(CART_LINE_VALIDATE, {
        key: "probe_filters.one-per-cart",
        order: 10,
        apply: (refusals, context) =>
          context.cartProductEntryIds.length > 0
            ? [...refusals, { messageKey: ONE_PER_CART, params: { limit: 1 } }]
            : refusals,
      }),
      defineValueFilter(ENTRY_BEFORE_PUBLISH, {
        key: "probe_filters.needs-summary",
        order: 10,
        apply: (refusals, context) =>
          context.contentTypeKey === "article" &&
          !(typeof context.data.summary === "string" && context.data.summary.trim())
            ? [...refusals, { messageKey: NEEDS_SUMMARY }]
            : refusals,
      }),
    ],
    messages: [
      defineCatalogue({
        unit: "probe_filters",
        locale: "en",
        messages: {
          [ONE_PER_CART]: "Only {limit} piece fits in a cart.",
          [NEEDS_SUMMARY]: "Write a summary before publishing.",
        },
      }),
      defineCatalogue({
        unit: "probe_filters",
        locale: "fa",
        messages: {
          [ONE_PER_CART]: "فقط {limit} قطعه در سبد جا می‌شود.",
          [NEEDS_SUMMARY]: "پیش از انتشار، خلاصه‌ای بنویسید.",
        },
      }),
    ],
  },
});
