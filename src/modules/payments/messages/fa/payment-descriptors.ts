/** Persian catalog — the payment providers and the fields of their configuration (#157). */
export const faPaymentDescriptors: Readonly<Record<string, string>> = {
  "payment.provider.stripe": "استرایپ",
  "payment.provider.offline": "پرداخت آفلاین",
  "payment.provider.zarinpal": "زرین‌پال",
  "payment.provider.zibal": "زیبال",
  "payment.provider.vandar": "وندار",
  "payment.provider.payping": "پی‌پینگ",
  "payment.provider.aqayepardakht": "آقای پرداخت",
  "payment.provider.nextpay": "نکست‌پی",
  "payment.provider.bitpay_ir": "بیت‌پی (bitpay.ir)",
  "payment.provider.mellat": "به‌پرداخت ملت",
  "payment.provider.saman": "پرداخت الکترونیک سامان (سپ)",
  "payment.provider.sadad": "سداد (بانک ملی)",
  "payment.provider.parsian": "تجارت الکترونیک پارسیان",
  "payment.provider.pasargad": "پرداخت الکترونیک پاسارگاد",
  "payment.provider.irankish": "ایران کیش",
  "payment.provider.asanpardakht": "آسان پرداخت پرشین",
  "payment.setting.callback_url": "نشانی بازگشت (خالی بگذارید تا نشانی خود این سامانه به کار رود)",
  "payment.setting.sandbox": "استفاده از محیط آزمایشی درگاه",
  "payment.setting.service_url": "نشانی سرویس (همان که با پایانهٔ شما داده شده است)",
  "payment.credential.merchant_id": "شناسه پذیرنده",
  "payment.credential.merchant": "کد پذیرنده",
  "payment.credential.api_key": "کلید API",
  "payment.credential.token": "توکن دسترسی",
  "payment.credential.pin": "پین",
  "payment.credential.terminal_id": "شناسه ترمینال",
  "payment.credential.terminal_number": "شماره ترمینال",
  "payment.credential.terminal_key": "کلید ترمینال",
  "payment.credential.username": "نام کاربری",
  "payment.credential.password": "رمز عبور",
  "payment.credential.acceptor_id": "شناسه پذیرنده (Acceptor)",
  "payment.credential.rsa_public_key": "کلید عمومی RSA درگاه (PEM)",
  "payment.credential.merchant_configuration_id": "شناسه پیکربندی پذیرنده",
  "payment.recheck.window_ended":
    "بانک این پرداخت را به‌موقع تأیید نکرد و پرداخت بسته شد. اگر مبلغی از حساب شما کسر شده باشد، بانک آن را بازمی‌گرداند.",
  "payment.recheck.unresolved":
    "برای تأیید این پرداخت به بانک دسترسی نبود؛ پرداخت بسته شد و یک کارشناس آن را بررسی می‌کند.",
  "payment.failure.declined":
    "بانک این پرداخت را نپذیرفت. می‌توانید دوباره امتحان کنید یا روش دیگری انتخاب کنید.",
  "payment.failure.abandoned":
    "پرداخت پیش از کامل شدن لغو شد.",
  "payment.failure.expired":
    "پرداخت به‌موقع کامل نشد. اگر مبلغی از حساب شما کسر شده باشد، بانک آن را بازمی‌گرداند.",
  "payment.failure.no_answer":
    "برای تأیید این پرداخت به بانک دسترسی نبود و فروشگاه آن را بررسی می‌کند.",
  "payment.failure.under_review":
    "فروشگاه باید این پرداخت را بررسی کند. لطفاً پیش از خبر فروشگاه دوباره پرداخت نکنید.",
  "payment.failure.refused_by_shop":
    "فروشگاه رسید پرداخت را نپذیرفت.",
  "payment.failure.not_started":
    "صفحهٔ پرداخت باز نشد و مبلغی کسر نشد. لطفاً دوباره امتحان کنید.",
  "payment.failure.withdrawn":
    "این پرداخت بسته شد، چون سفارش یا مبلغ قابل پرداخت تغییر کرد.",
};
