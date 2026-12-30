/**
 * What an order's history says about each event (#312) — Persian.
 *
 * Parity with `en/order-event.ts`, key for key. `{label}` is the workflow's own
 * name for a move, as the shop wrote it.
 */
export const faOrderEvent = {
  "order.event.created": "سفارش ثبت شد ({orderNumber}).",
  "order.event.payment_failed": "پرداخت انجام نشد.",
  "order.event.payment_abandoned": "مشتری بدون پرداخت از صفحهٔ پرداخت خارج شد.",
  "order.event.payment_received": "پرداخت دریافت شد.",
  "order.event.payment_confirmed": "پرداخت تأیید شد.",
  "order.event.payment_recorded_at_desk": "پرداخت در میز سفارش ثبت شد.",
  "order.event.offline_payment_confirmed": "پرداخت آفلاین تأیید شد.",
  "order.event.offline_payment_rejected": "پرداخت آفلاین رد شد.",
  "order.event.payment_cancelled_at_gateway": "پرداخت در درگاه لغو شد.",
  "order.event.payment_receipt_submitted": "رسید پرداخت آفلاین فرستاده شد.",
  "order.event.nothing_to_pay": "مبلغی برای پرداخت نبود؛ سفارش همان هنگام ثبت پرداخت‌شده شد.",
  "order.event.paid_after_edit": "پس از ویرایش، مبلغی برای پرداخت نماند؛ سفارش پرداخت‌شده شد.",
  "order.event.paid_from_store_credit": "تمام مبلغ از اعتبار فروشگاهی پرداخت شد.",
  "order.event.refunded": "مبلغ پرداخت بازپرداخت شد.",
  "order.event.partially_refunded": "بخشی از مبلغ پرداخت در درگاه بازپرداخت شد.",
  "order.event.payment_returned": "مبلغی که حضوری دریافت شده بود بازگردانده شد.",
  "order.event.paid_above_total":
    "بیش از جمع کنونی سفارش دریافت شده است. مازاد باید بازگردانده شود.",
  "order.event.excess_refunded":
    "مبلغی که بیش از جمع تازهٔ سفارش از کارت گرفته شده بود بازگردانده شد.",
  "order.event.refund_due": "مبلغی که حضوری دریافت شده باید بازگردانده شود.",
  "order.event.added_piece_unavailable": "کالای افزوده‌شده برای فروش موجود نبود.",
  "order.event.pieces_unavailable_at_sale": "هنگام پرداخت سفارش، برخی از کالاها دیگر موجود نبودند.",
  "order.event.invoice_not_issued": "سفارش پرداخت شد و هیچ فاکتوری برای آن صادر نشد.",
  "order.event.membership_not_activated":
    "سفارش پرداخت شد و عضویت فعال نشد: خریدار از قبل طرح دیگری از همین دسته دارد.",
  "order.event.superseded": "سفارش {orderNumber} جای آن را گرفت.",
  "order.event.superseded_by_checkout":
    "با ثبت دوبارهٔ همین سبد خرید، سفارش تازه‌ای جای آن را گرفت.",
  "order.event.claimed_by_account": "مهمان وارد حساب شد؛ سفارش اکنون از آنِ حساب اوست.",
  "order.event.finalised_at_desk": "سفارش در میز سفارش نهایی شد.",
  "order.event.draft_abandoned": "پیش‌نویس کنار گذاشته شد.",
  "order.event.transition": "{label}.",
  "order.event.auto_transition": "خودکار: {label} پس از {minutes} دقیقه.",
} as const;
