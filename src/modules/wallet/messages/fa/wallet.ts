/** Persian catalog — customer wallet / store credit (M29 T29.17). */
export const faWallet: Readonly<Record<string, string>> = {
  // نام کیف‌پولی که سامانه می‌سازد (#243).
  "wallet.title.store_credit": "اعتبار فروشگاهی",
  "wallet.code_taken_other_currency":
    "این مشتری از پیش کیف پولی با کد «{code}» به ارز {currency} دارد، نه به ارز درخواستی.",
  "wallet.idempotency_key_mismatch":
    "سربرگ Idempotency-Key و idempotencyKey بدنه باید یک کلید باشند.",
  "wallet.instance_only":
    "کیف پول‌ها پول کل سامانه را نگه می‌دارند؛ فقط اپراتوری که از طرف کل سامانه کار می‌کند می‌تواند همهٔ آن‌ها را ببیند.",
  "wallet.not_found": "کیف پول پیدا نشد.",
  "wallet.hold_not_found": "بلوکه‌ی کیف پول پیدا نشد.",
  "wallet.hold_not_active": "این بلوکه‌ی کیف پول دیگر فعال نیست.",
  "wallet.insufficient_funds": "موجودی قابل‌استفاده‌ی این کیف پول کافی نیست.",
  "wallet.invalid_amount": "مبلغ باید یک عدد صحیح مثبت باشد.",
  "wallet.amount_too_large":
    "این مبلغ، یا موجودی‌ای که پس از آن می‌ماند، از سقف یک کیف پول بیشتر است.",
  "wallet.balance_drift": "موجودی کیف پول در حال محاسبه‌ی دوباره است — لطفاً دوباره تلاش کنید.",
  "wallet.currency_mismatch": "ارز کیف پول همخوان نیست.",
  "wallet.transfer_same_wallet": "برای انتقال به دو کیف پول متفاوت نیاز است.",
  "wallet.frozen": "این کیف پول مسدود است و در حال حاضر قابل استفاده نیست.",
  "wallet.reason_required": "برای این تعدیل، دلیل الزامی است.",
  "wallet.cannot_adjust_own":
    "نمی‌توانید کیف پول خودتان را تعدیل کنید. از مدیر دیگری بخواهید این تعدیل را انجام دهد.",
  "wallet.deposit_not_found": "آن شارژ کیف پول پیدا نشد.",
  "wallet.deposit_choose_one": "یا مبلغ را بفرستید یا یک بستهٔ شارژ، نه هر دو.",
  "wallet.deposit_amount_unavailable": "شارژ با مبلغ دلخواه در اینجا در دسترس نیست.",
  "wallet.deposit_products_unavailable": "بسته‌های شارژ در اینجا در دسترس نیستند.",
  "wallet.top_up_product_not_found": "این بستهٔ شارژ پیدا نشد.",
  "wallet.top_up_product_key_taken": "بستهٔ شارژی با این کلید از قبل وجود دارد.",
  "wallet.top_up_product_currency": "واحد پول این بستهٔ شارژ با این کیف پول یکی نیست.",
  "wallet.top_up_product_unsellable":
    "بستهٔ شارژ فقط وقتی فعال می‌شود که در یک فروشگاهِ متصل یا با یک روش پرداختِ در دسترس فروخته شود.",
  "wallet.top_up_store_incomplete": "فروشگاه هم ارائه‌دهنده می‌خواهد و هم شناسهٔ محصول.",
  "wallet.top_up_price_below_minimum": "قیمت از حداقلِ {minimum} کمتر است.",
  "wallet.top_up_method_unavailable": "این بستهٔ شارژ با روش پرداخت خریدنی نیست.",
  "wallet.top_up_method_required": "برای خرید این بستهٔ شارژ یک روش پرداخت انتخاب کنید.",
  "wallet.receipt_provider_unavailable": "فروشگاهی که بتواند این خرید را تأیید کند متصل نیست.",
  "wallet.deposit_not_by_receipt": "این شارژ با رسید تأیید نمی‌شود.",
  "wallet.deposit_closed": "این شارژ بسته شده است.",
  "wallet.receipt_mismatch": "این رسید برای این شارژ نیست.",
  "wallet.receipt_refunded": "وجه این خرید برگشت داده شده است.",
  "wallet.receipt_already_used": "این رسید قبلاً برای یک شارژ استفاده شده است.",
  "wallet.no_exchange_rate": "برای این جفت‌ارز نرخ تبدیلی موجود نیست.",
  // The contract other modules call (M80 T80.3).
  "wallet.unknown_kind": "هیچ ماژولی نوع تراکنش کیف پول «{kind}» را تعریف نکرده است.",
  "wallet.kind_wrong_direction":
    "نوع تراکنش کیف پول «{kind}» را نمی‌توان به‌صورت {direction} ثبت کرد.",
  "wallet.idempotency_mismatch":
    "این کلید یکتایی پیش‌تر برای جابه‌جایی دیگری در کیف پول به‌کار رفته است.",
  "wallet.charge_not_found": "با این کلید یکتایی هیچ برداشتی انجام نشده است.",
  "wallet.charge_timed_out": "برداشت بیش از حد طول کشید و آزاد شد. مبلغی کسر نشد.",
  "wallet.no_wallet": "این حساب در آن ارز کیف پولی ندارد.",
  "wallet.charge_in_progress": "برداشتی با این کلید یکتایی هم‌اکنون در حال انجام است.",
  "wallet.idempotency_key_required": "هر جابه‌جایی در کیف پول به یک کلید یکتایی نیاز دارد.",
  "wallet.reference_required":
    "هر جابه‌جایی در کیف پول باید رکورد مربوط به خود را داشته باشد: نوع و شناسه.",
  "wallet.invalid_timeout": "مهلت انجام برداشت باید عددی مثبت بر حسب میلی‌ثانیه باشد.",
  "wallet.entry_not_found": "این تراکنش کیف پول پیدا نشد.",
  "wallet.invalid_range": "پایان بازه پیش از آغاز آن است.",
  // What a statement calls each kind of entry the wallet writes by itself.
  "wallet.kind.admin_adjust": "تعدیل",
  "wallet.kind.deposit": "شارژ",
  "wallet.kind.transfer": "انتقال",
  "wallet.kind.deposit_reversal": "برگشت شارژ",
  "wallet.kind.account_merge_out": "انتقال به حساب ادغام‌شده",
  "wallet.kind.account_merge_in": "انتقال از حساب ادغام‌شده",
  // The words the system itself writes as an entry's reason, one for each
  // sentence of WALLET_ENTRY_REASON (`src/modules/wallet/public/entry-reasons.ts`).
  "wallet.entry_reason.top_up": "شارژ کیف پول",
  "wallet.entry_reason.top_up_refunded": "بازپرداخت شارژ",
  "wallet.entry_reason.transfer": "انتقال بین کیف پول‌ها",
  "wallet.entry_reason.conversion": "تبدیل ارز بین کیف پول‌ها",
  "wallet.entry_reason.account_merge": "ادغام حساب‌ها",
  "wallet.entry_reason.checkout": "پرداخت هنگام تسویه‌حساب",
};
