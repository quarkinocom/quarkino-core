/**
 * Persian catalog — payments (M81 T81.7): a provider, a method, a transaction
 * and a receipt. These were lines of commerce's `checkout.ts` while payments were a
 * part of the shop; the `payment` namespace is this module's now, and every
 * key and text is as it was.
 */
export const faPayment: Readonly<Record<string, string>> = {
  // Payment providers (T29.24).
  "payment.methods_instance_only":
    "روش‌های پرداخت برای کل سامانه‌اند. برای کار با آن‌ها، در سازمان خودِ سامانه باشید.",
  "payment.provider_not_registered": "این سامانه چنین ارائه‌دهندهٔ پرداختی ندارد.",
  "payment.provider_unknown": "این روش پرداخت در دسترس نیست.",
  "payment.transaction_not_found": "رکورد پرداخت پیدا نشد.",
  // Payment methods / paths (T29.25).
  "payment.method_not_found": "روش پرداخت پیدا نشد.",
  "payment.offline_provider_mismatch":
    "نشانهٔ «آفلاین» این روش با درگاهش نمی‌خواند: فقط درگاه آفلاین آفلاین است.",
  "payment.method_key_exists": "روش پرداختی با این کلید از قبل وجود دارد.",
  // Offline / manual payments (T29.25(b)).
  "payment.method_not_offline": "این روش پرداخت یک مسیر پرداخت آفلاین نیست.",
  "payment.receipt_required": "لطفاً کد پیگیری پرداخت را وارد کنید یا رسید را بارگذاری کنید.",
  "payment.receipt_asset_not_found": "فایل رسید پیدا نشد.",
  "payment.not_claimable": "این پرداخت دیگر رسید نمی‌پذیرد.",
  "payment.not_confirmable": "این پرداخت دیگر قابل تأیید نیست.",
  "payment.outgoing_not_confirmable":
    "این پولی است که بیرون می‌رود، نه رسید دریافت. با بازپرداخت خودش تسویه می‌شود، نه با تأیید در اینجا.",
  "payment.gateway_not_confirmed":
    "درگاه پرداخت این پرداخت را تأیید نکرده است، پس در اینجا هم تأیید نمی‌شود. آن را نزد درگاه پیگیری کنید.",
  "payment.not_rejectable": "این پرداخت دیگر قابل رد کردن نیست.",
};
