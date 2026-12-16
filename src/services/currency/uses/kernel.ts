import { counted, defineCurrencyUse } from "./define.js";

/**
 * The kernel's own tables that store integer minor units beside a currency
 * column (#1331, BUG-MONEY-01): the metered spend of its notification and
 * automation vendors. A vendor bills in its own currency, and the alerts the
 * no-ceiling policy rests on (D45.4) convert these costs by that currency's
 * minor unit, so changing it would silently rescale every recorded cost. Each
 * guards `minorUnit` only: a spent cost is a record, and switching the
 * currency off only makes it unconvertible, which the alerts name.
 *
 * 🔒 Each only reads, through the client it is handed.
 */

export const notificationAttemptCurrencyUse = defineCurrencyUse({
  key: "kernel.notification-attempts",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "notificationAttempts",
      await db.notificationAttempt.count({ where: { currencyCode: code } }),
    );
  },
});

export const modelUsageCurrencyUse = defineCurrencyUse({
  key: "kernel.model-usage",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted("modelUsage", await db.modelUsage.count({ where: { currencyCode: code } }));
  },
});

export const bulkTranslationRunCurrencyUse = defineCurrencyUse({
  key: "kernel.bulk-translation-runs",
  guards: ["minorUnit"],
  async find({ code }, db) {
    return counted(
      "bulkTranslationRuns",
      await db.bulkTranslationRun.count({ where: { currencyCode: code } }),
    );
  },
});

export const KERNEL_CURRENCY_USES = Object.freeze([
  notificationAttemptCurrencyUse,
  modelUsageCurrencyUse,
  bulkTranslationRunCurrencyUse,
]);
