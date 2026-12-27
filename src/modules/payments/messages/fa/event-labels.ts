/** Persian catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const faPaymentsEventLabels: Readonly<Record<string, string>> = {
  "payments_event.payments.amount_mismatch.label": "تأیید پرداخت با مبلغش نمی‌خواند (عملیات)",
  "payments_event.payments.amount_mismatch.description":
    "وقتی پرداختی با مبلغ یا ارزی جز آنچه خواسته شده تأیید می‌شود؛ چیزی پرداخت‌شده ثبت نمی‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "payments_event.payments.confirmed.label": "پرداخت تأیید شد",
  "payments_event.payments.confirmed.description":
    "وقتی پرداختی تأیید می‌شود که پیام دیگری، مانند تأیید سفارش، از آن خبر نمی‌دهد. به پرداخت‌کننده فرستاده می‌شود.",
  "payments_event.payments.needs_review.label": "پرداختی رسید و اعمال نشد (عملیات)",
  "payments_event.payments.needs_review.description":
    "وقتی پولی می‌رسد ولی به آنچه برایش بوده نمی‌نشیند، برای نمونه چون پیش‌تر پرداخت شده است. به نشانی‌های عملیات فرستاده می‌شود.",
  "payments_event.payments.receipt_submitted.label": "رسید پرداختی در انتظار بازبینی است (عملیات)",
  "payments_event.payments.receipt_submitted.description":
    "وقتی پرداخت‌کننده رسید یا شمارهٔ پیگیری بانکی می‌فرستد که اپراتور باید تأییدش کند. به نشانی‌های عملیات فرستاده می‌شود.",
  "payments_event.payments.rejected.label": "رسید پرداخت رد شد",
  "payments_event.payments.rejected.description":
    "وقتی اپراتور رسید پرداختی را نمی‌پذیرد. به پرداخت‌کننده فرستاده می‌شود، با دلیل آن.",
};
