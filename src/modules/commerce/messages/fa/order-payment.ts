/** پولی که کاربر پنل برای یک سفارش ثبت می‌کند (#9). */
export const faOrderPayment = {
  "order_payment.key_reused":
    "این کلید یکتایی پیش‌تر برای پرداختی روی سفارش دیگری به کار رفته است. کلید تازه‌ای بفرستید.",
  "order_payment.order_draft": "این سفارش هنوز پیش‌نویس است. پیش از ثبت پول، آن را نهایی کنید.",
  "order_payment.order_ended":
    "این سفارش به پایان رسیده است ({state})، پس دیگر پولی برای آن ثبت نمی‌شود.",
  "order_payment.effective_at_future": "پرداخت نمی‌تواند در آینده رسیده باشد.",
  "order_payment.effective_at_too_old":
    "این فروشگاه حداکثر {maxDays} روز عقب‌بردن تاریخ پرداخت را می‌پذیرد.",
} as const;
