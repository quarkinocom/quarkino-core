/** Persian catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const faWalletEventLabels: Readonly<Record<string, string>> = {
  "wallet_event.wallet.credited.label": "کیف پول شارژ شد",
  "wallet_event.wallet.credited.description":
    "وقتی به کیف پولی اعتبار فروشگاهی افزوده می‌شود. به صاحب کیف پول فرستاده می‌شود.",
  "wallet_event.wallet.debited.label": "از کیف پول برداشت شد",
  "wallet_event.wallet.debited.description":
    "وقتی اعتبار فروشگاهی از کیف پولی خرج یا جابه‌جا می‌شود. به صاحب کیف پول فرستاده می‌شود.",
  "wallet_event.wallet.hold_expired.label": "نگه‌داشت کیف پول منقضی شد (عملیات)",
  "wallet_event.wallet.hold_expired.description":
    "وقتی اعتبار نگه‌داشته‌شده در کیف پولی به‌موقع خرج یا آزاد نمی‌شود و برمی‌گردد. به نشانی‌های عملیات فرستاده می‌شود.",
  "wallet_event.wallet.receipt_provider_refused.label":
    "یک فروشگاه کلید سامانه را نپذیرفت (عملیات)",
  "wallet_event.wallet.receipt_provider_refused.description":
    "وقتی فروشگاه اپلیکیشن کلید این سامانه را نمی‌پذیرد و هیچ شارژی که از آن خریده شود به کیف پول نمی‌رسد. تا وقتی ادامه دارد روزی یک بار، به نشانی‌های عملیات فرستاده می‌شود.",
  "wallet_event.wallet.reconciliation_mismatch.label": "موجودی کیف پول با دفترش نمی‌خواند (عملیات)",
  "wallet_event.wallet.reconciliation_mismatch.description":
    "وقتی بررسی روزانه کیف پول‌هایی پیدا می‌کند که مانده‌شان با تاریخچه‌شان نمی‌خواند؛ چیزی تغییر نمی‌کند. به نشانی‌های عملیات فرستاده می‌شود.",
  "wallet_event.wallet.top_up_refund_uncovered.label":
    "شارژ بازپرداخت‌شدهٔ کیف پول پیش‌تر خرج شده بود (عملیات)",
  "wallet_event.wallet.top_up_refund_uncovered.description":
    "وقتی فروشگاه اپلیکیشن شارژی را که خرج شده بازپرداخت می‌کند و کیف پول تا رسیدگی اپراتور مسدود می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "wallet_event.wallet.top_up_reversed.label": "شارژ کیف پول پس از بازپرداخت برگشت خورد (عملیات)",
  "wallet_event.wallet.top_up_reversed.description":
    "وقتی فروشگاه اپلیکیشن شارژی را بازپرداخت می‌کند و اعتبارش از کیف پول کم می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
};
