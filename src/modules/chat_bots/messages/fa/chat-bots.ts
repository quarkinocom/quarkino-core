/** Persian catalogue of the `chat_bots` module (M81 T81.16). */
export const faChatBots: Readonly<Record<string, string>> = {
  "chat_bots.invoice_provider": "صورت‌حساب درون گفت‌وگو (ربات پیام‌رسان)",
  "chat_bots.provider": "ربات پیام‌رسان (تلگرام یا بله)",
  "chat_bots.channel.dialect": "پیام‌رسان (`telegram` یا `bale`)",
  "chat_bots.channel.dialect_pattern":
    "باید یکی از پیام‌رسان‌های پشتیبانی‌شده باشد: `telegram` یا `bale`.",
  "chat_bots.channel.token": "توکن بازو",
  "chat_bots.channel.wallet_token": "توکن پرداخت (توکن کیف پول بازو)",
  "chat_bots.channel.webhook_secret": "رمز وب‌هوک (با chat:webhook:set تنظیم می‌شود)",
  "chat_bots.channel.webhook_secret_before":
    "رمز پیشین وب‌هوک (تا وقتی پیام‌رسان پاسخ نداده نگه داشته می‌شود)",
  "chat_bots.channel.webhook_url": "نشانی وب‌هوک (با chat:webhook:set تنظیم می‌شود)",
  "chat_bots.identity.telegram": "تلگرام",
  "chat_bots.identity.bale": "بله",
  "chat_bots.invoice.not_payable":
    "این صورت‌حساب دیگر قابل پرداخت نیست. لطفاً صورت‌حساب تازه‌ای بخواهید.",
  "chat_bots.invoice.refund_unsupported":
    "پرداختی که با صورت‌حساب پیام‌رسان گرفته شده از اینجا برگشت داده نمی‌شود. آن را از همان کیف پولی که دریافت شده برگردانید.",
  "chat_bots.bots_are_the_instances": "بازوها متعلق به کل سامانه‌اند. در سازمان اصلی کار کنید.",
  "chat_bots.webhook.busy": "شخص دیگری در حال تنظیم وب‌هوک است. کمی بعد دوباره تلاش کنید.",
  "chat_bots.webhook.not_configured": "این بازو هنوز پیام‌رسان یا توکن ندارد.",
  "chat_bots.webhook.refused": "پیام‌رسان وب‌هوک را نپذیرفت (کد {code}). چیزی تغییر نکرد.",
  "chat_bots.webhook.unanswered":
    "پیام‌رسان پاسخی نداد و معلوم نیست تغییر را پذیرفته باشد. پیام‌ها همچنان می‌رسند. برای تمام شدن کار دوباره تلاش کنید.",
  "chat_bots.update.not_found": "چنین به‌روزرسانی وجود ندارد.",
  "chat_bots.update.not_retryable":
    "فقط به‌روزرسانی ناموفق یا نگه‌داشته‌شده دوباره امتحان می‌شود (این یکی {status} است).",
  "chat_bots.update.not_settleable":
    "فقط به‌روزرسانی ناموفق یا نگه‌داشته‌شده را می‌شود بسته‌شده کرد (این یکی {status} است).",
  "chat_bots.update.status_word.PENDING": "در صف",
  "chat_bots.update.status_word.HANDLED": "انجام‌شده",
  "chat_bots.update.status_word.FAILED": "ناموفق",
  "chat_bots.update.status_word.KEPT": "نگه‌داشته‌شده",
  "chat_bots.update.status_word.UNHANDLED": "بدون رسیدگی‌کننده",
  "chat_bots.update.status_word.SETTLED": "بسته‌شده",
};
