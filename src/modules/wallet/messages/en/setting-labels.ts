/** English catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const enWalletSettingLabels: Readonly<Record<string, string>> = {
  "wallet_setting.group.wallet": "Wallet",
  "wallet_setting.wallet_auto_currencies.label":
    "Wallet currencies (comma-separated ISO codes; blank = default)",
  "wallet_setting.wallet_auto_provision.label": "Create a wallet automatically for new users",
  "wallet_setting.wallet_cafebazaar_api_secret.label":
    "Cafe Bazaar: the app's API key (from the developer panel)",
  "wallet_setting.wallet_cafebazaar_package_name.label": "Cafe Bazaar: the app's package name",
  "wallet_setting.wallet_deposit_mode.label": "What a wallet top-up may be",
  "wallet_setting.wallet_deposit_mode.option.both": "Any amount, or a top-up product",
  "wallet_setting.wallet_deposit_mode.option.free_amount": "Any amount",
  "wallet_setting.wallet_deposit_mode.option.products": "Top-up products only",
  "wallet_setting.wallet_hold_max_age_minutes.label":
    "Release a wallet hold nobody resolved after (minutes)",
  "wallet_setting.wallet_top_up_min_price.label":
    "Lowest price of a top-up product, by currency, in minor units (a JSON object of currency codes to amounts)",
  "wallet_setting.wallet_deposit_mode.search_words": "top up, credit",
};
