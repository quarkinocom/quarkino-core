/**
 * Persian catalog — a payment for any module's record (M81 T81.8): what
 * `POST /me/payments`, the receipt routes and the operator's queue refuse
 * with. The `payments` namespace beside `payment`, which keeps the keys the
 * shop's routes have always answered with.
 */
export const faPayments: Readonly<Record<string, string>> = {
  "payments.payable_not_found": "اینجا چیزی برای پرداخت وجود ندارد.",
  "payments.payable_expired": "مهلت پرداخت این مورد گذشته است.",
  "payments.method_unavailable": "این روش پرداخت در دسترس نیست.",
  "payments.method_required": "یک روش پرداخت انتخاب کنید.",
  "payments.currency_not_supported": "این روش پرداخت {currency} را نمی‌پذیرد.",
  "payments.return_url_not_allowed": "این نشانی بازگشت جزو نشانی‌های مجاز این فروشگاه نیست.",
  "payments.already_paid": "این مورد قبلاً پرداخت شده است.",
  "payments.attempt_closed": "این تلاش پرداخت پایان یافته است. پرداخت تازه‌ای آغاز کنید.",
  "payments.payment_not_found": "پرداخت پیدا نشد.",
  "payments.not_awaiting_receipt": "این پرداخت در انتظار رسید نیست.",
  "payments.not_cancellable": "این پرداخت دیگر قابل لغو نیست.",
  "payments.receipt_not_recorded":
    "این رسید را پرداخت‌کننده فرستاده است و باز شدن آن ثبت نشد، بنابراین باز نشد. کمی بعد دوباره تلاش کنید.",
  "payments.receipt_not_found": "این پرداخت رسیدی ندارد.",
  "payments.reject_reason_required":
    "دلیلی بین ۱ تا ۳۰۰ نویسه بنویسید: به پرداخت‌کننده نشان داده می‌شود.",
};
