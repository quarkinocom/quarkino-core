/**
 * The customer-facing order tracker (M50 T50.8, #229) — Persian.
 *
 * Parity with `en/order-tracker.ts`, key for key; the wording is the customer's
 * and never the operator's.
 */
export const faOrderTracker = {
  "order_tracker.created": "سفارش ثبت شد",
  "order_tracker.pending_payment": "در انتظار پرداخت",
  "order_tracker.paid": "پرداخت دریافت شد",
  "order_tracker.payment_failed": "پرداخت انجام نشد",
  "order_tracker.payment_receipt_submitted": "رسید پرداخت دریافت شد",
  "order_tracker.packed": "بسته‌بندی شد",
  "order_tracker.handed_to_courier": "تحویل پیک شد",
  "order_tracker.shipped": "در راه رسیدن به شماست",
  "order_tracker.out_for_delivery": "برای تحویل ارسال شد",
  "order_tracker.delivered": "تحویل داده شد",
  "order_tracker.cancelled": "لغو شد",
  "order_tracker.refunded": "بازپرداخت شد",
  "order_tracker.claim_raised": "درخواست مرجوعی ثبت شد",
  "order_tracker.claim_received": "مرجوعی دریافت شد",
  "order_tracker.claim_resolved": "مرجوعی تعیین‌تکلیف شد",
} as const;
