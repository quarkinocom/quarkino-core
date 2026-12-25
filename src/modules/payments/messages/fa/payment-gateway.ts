/** Persian catalog — payment gateways (M62b T62.4, #2). */
export const faPaymentGateway: Readonly<Record<string, string>> = {
  "payment_gateway.not_configured": "این درگاه پرداخت هنوز روی این سامانه پیکربندی نشده است.",
  "payment_gateway.currency_not_supported":
    "این درگاه پرداخت نمی‌تواند پرداخت به {currency} را بپذیرد.",
  "payment_gateway.amount_out_of_range": "این مبلغ خارج از محدوده‌ای است که این درگاه می‌پذیرد.",
  "payment_gateway.gateway_refused": "درگاه پرداخت این پرداخت را نپذیرفت.",
  "payment_gateway.gateway_unavailable":
    "درگاه پرداخت در حال حاضر در دسترس نیست. لطفاً کمی بعد دوباره تلاش کنید.",
  "payment_gateway.refund_not_supported":
    "{provider} نمی‌تواند بازپرداخت را از طریق درگاه برگرداند؛ این بازپرداخت باید به‌صورت دستی انجام شود.",
};
