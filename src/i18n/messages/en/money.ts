/**
 * English catalog — money arithmetic (M29 T29.1): what `src/lib/money/money.ts`
 * refuses; and the currency registry and its rates (`currency.`), the
 * kernel's since M76 T76.2 (IDEA-76.4), moved from commerce's `pricing.ts`.
 *
 * Tax, prices, customer groups, price lists and campaigns are commerce's, in
 * `src/modules/commerce/messages/en/pricing.ts` (M72 T72.6).
 */
export const enMoney: Readonly<Record<string, string>> = {
  "money.invalid_amount": "“{amount}” is not a valid amount in minor units.",
  "money.invalid_number": "The {what} is not a valid number.",
  "money.invalid_currency": "“{currency}” is not a usable currency.",
  "money.invalid_rate": "“{rate}” is not a valid exchange rate.",
  "money.invalid_allocation": "An amount can only be split across non-negative whole weights.",
  "money.amount_too_large":
    "That amount, or a total it would make, is more than can be stored: the largest is 2,147,483,647 of the currency's smallest unit.",
  "money.currency_mismatch": "Amounts in {left} and {right} cannot be combined.",
  "currency.not_found": "Currency “{code}” was not found.",
  "currency.no_default": "No default currency is configured.",
  "currency.invalid_code": "A currency code is three upper-case letters (ISO 4217).",
  "currency.invalid_minor_unit": "Minor unit must be a whole number between 0 and 8.",
  "currency.invalid_rate":
    "A rate is a positive decimal such as 1.0856: at least 0.0000000001, and at most 14 digits before the point.",
  "currency.invalid_effective_at": "The effective date is not a valid date.",
  "currency.rate_same_pair": "A currency cannot have a rate against itself.",
  "currency.already_exists": "Currency “{code}” already exists.",
  "currency.default_changed":
    "Another currency was made the default at the same moment. Look at the list and try again.",
  "currency.default_required": "The instance needs a default currency — promote another one first.",
  "currency.default_must_be_active":
    "The default currency must be active — activate it first, or choose another default.",
  "currency.in_use": "Currency “{code}” is still in use: {blockers}. Change those first.",
  "currency.use.default": "the default currency",
  "currency.use.orders": "{count} order(s)",
  "currency.use.contentType": "the sale settings of {count} content type(s)",
  "currency.use.orderRefundAttempts": "{count} refund(s) under way",
  "currency.use.subscriptionChargeAttempts": "{count} membership charge(s) under way",
  "currency.use.paymentTransactions": "{count} payment(s) under way",
  "currency.use.wallets": "{count} wallet(s) with a balance",
  "currency.use.walletDeposits": "{count} top-up(s) under way",
  "currency.use.walletTopUpProducts": "{count} top-up product(s) on sale",
  "currency.minor_unit_locked":
    "“{code}” already has money recorded in it, so its minor unit can no longer change.",
  "currency.provider_manual": "Entered by an admin",
  "currency.provider_ecb": "European Central Bank (daily)",
};
