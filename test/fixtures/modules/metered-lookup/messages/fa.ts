import type { en } from "./en.js";

/**
 * The module's words in Persian. The keys are `en.ts`'s, one for one: the type
 * makes a missing or an extra key a compile error, where a bare `as const`
 * would let the two drift.
 */
export const fa = {
  "metered_lookup.provider_failed": "پاسخ این استعلام دریافت نشد. مبلغی از شما کسر نشده است.",
  "metered_lookup.provider_missing": "هیچ سرویس‌دهنده‌ای برای استعلام تنظیم نشده است.",
  "metered_lookup.provider_cannot_stream": "ارائه‌دهندهٔ تنظیم‌شده نمی‌تواند پاسخ را تکه‌تکه بدهد.",
  "metered_lookup.not_found": "این جست‌وجو پیدا نشد.",
  "metered_lookup.not_running": "این جست‌وجو دیگر در حال پاسخ‌گیری نیست.",
  "metered_lookup.already_answering":
    "یکی از جست‌وجوهای شما هنوز در حال پاسخ‌گیری است. پیش از شروع جست‌وجوی بعدی منتظر بمانید یا آن را متوقف کنید.",
  "metered_lookup.too_many": "در زمانی کوتاه جست‌وجوهای زیادی شروع شده است. لطفاً کمی صبر کنید.",
  "metered_lookup.retrying": "پاسخ دوباره از ابتدا تولید می‌شود.",
  "metered_lookup.hold_expired": "این جست‌وجو به‌موقع پاسخ داده نشد. هزینه‌ای از شما کسر نشد.",
  "metered_lookup.kind.fee": "استعلام",
} as const satisfies Record<keyof typeof en, string>;
