/**
 * Persian catalog — money arithmetic (M29 T29.1) and the currency registry
 * (M76 T76.2). Mirrors `en/money.ts` key for key.
 */
export const faMoney: Readonly<Record<string, string>> = {
  "money.invalid_amount": "«{amount}» مقدار معتبری بر حسب واحد خرد نیست.",
  "money.invalid_number": "مقدار {what} عدد معتبری نیست.",
  "money.invalid_currency": "«{currency}» ارز قابل استفاده‌ای نیست.",
  "money.invalid_rate": "«{rate}» نرخ تبدیل معتبری نیست.",
  "money.invalid_allocation": "تقسیم مبلغ فقط با وزن‌های صحیح و نامنفی ممکن است.",
  "money.amount_too_large":
    "این مبلغ، یا جمعی که می‌سازد، بیش از حد قابل ذخیره است: بیشترین مقدار ۲٬۱۴۷٬۴۸۳٬۶۴۷ واحد از کوچک‌ترین واحد ارز است.",
  "money.currency_mismatch": "مبالغ {left} و {right} با هم قابل جمع نیستند.",
  "currency.not_found": "ارز «{code}» پیدا نشد.",
  "currency.no_default": "هیچ ارز پیش‌فرضی تنظیم نشده است.",
  "currency.invalid_code": "کد ارز باید سه حرف بزرگ لاتین باشد (ISO 4217).",
  "currency.invalid_minor_unit": "واحد خرد باید عددی صحیح بین ۰ تا ۸ باشد.",
  "currency.invalid_rate":
    "نرخ یک عدد اعشاری مثبت مانند 1.0856 است: دست‌کم 0.0000000001 و حداکثر ۱۴ رقم پیش از ممیز.",
  "currency.invalid_effective_at": "تاریخ اعمال معتبر نیست.",
  "currency.rate_same_pair": "یک ارز نمی‌تواند نرخی نسبت به خودش داشته باشد.",
  "currency.already_exists": "ارز «{code}» از قبل وجود دارد.",
  "currency.default_changed": "هم‌زمان ارز دیگری پیش‌فرض شد. فهرست را بررسی و دوباره تلاش کنید.",
  "currency.default_required":
    "سامانه به یک ارز پیش‌فرض نیاز دارد — ابتدا ارز دیگری را پیش‌فرض کنید.",
  "currency.default_must_be_active":
    "ارز پیش‌فرض باید فعال باشد — ابتدا آن را فعال کنید یا ارز دیگری را پیش‌فرض کنید.",
  "currency.in_use": "ارز «{code}» هنوز در کار است: {blockers}. ابتدا آن‌ها را تغییر دهید.",
  "currency.use.default": "ارز پیش‌فرض",
  "currency.use.orders": "{count} سفارش",
  "currency.use.contentType": "تنظیمات فروش {count} نوع محتوا",
  "currency.use.orderRefundAttempts": "{count} بازپرداخت در جریان",
  "currency.use.subscriptionChargeAttempts": "{count} پرداخت عضویت در جریان",
  "currency.use.paymentTransactions": "{count} پرداخت در جریان",
  "currency.use.wallets": "{count} کیف پول دارای موجودی",
  "currency.use.walletDeposits": "{count} شارژ کیف پول در جریان",
  "currency.use.walletTopUpProducts": "{count} محصول شارژ کیف پول در حال فروش",
  "currency.minor_unit_locked":
    "برای «{code}» مبلغ ثبت شده است، پس واحد خردش دیگر قابل تغییر نیست.",
  "currency.provider_manual": "ورود دستی توسط ادمین",
  "currency.provider_ecb": "بانک مرکزی اروپا (روزانه)",
};
