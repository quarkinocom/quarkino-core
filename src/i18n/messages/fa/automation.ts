/**
 * Persian catalog — machine translation and the model providers (M45).
 * Mirrors `en/automation.ts` key for key; the parity test fails on any
 * key present in one locale and missing from the other.
 */
export const faAutomation: Readonly<Record<string, string>> = {
  // --- the provider seam and its controls (T45.2a, T45.3d) ------------------
  "automation.provider_wrong_purpose":
    "\u0627\u0631\u0627\u0626\u0647\u200c\u062f\u0647\u0646\u062f\u0647\u0654 \u00ab{provider}\u00bb \u0628\u0631\u0627\u06cc {purpose} \u062b\u0628\u062a \u0646\u0634\u062f\u0647 \u0627\u0633\u062a. \u0628\u0631\u0627\u06cc \u0627\u06cc\u0646\u200c\u0647\u0627 \u062b\u0628\u062a \u0634\u062f\u0647 \u0627\u0633\u062a: {purposes}. \u0627\u0631\u0627\u0626\u0647\u200c\u062f\u0647\u0646\u062f\u0647\u200c\u0627\u06cc \u0627\u0646\u062a\u062e\u0627\u0628 \u06a9\u0646\u06cc\u062f \u06a9\u0647 \u0627\u06cc\u0646 \u0647\u062f\u0641 \u0631\u0627 \u067e\u0634\u062a\u06cc\u0628\u0627\u0646\u06cc \u06a9\u0646\u062f\u060c \u06cc\u0627 \u0627\u06cc\u0646 \u06cc\u06a9\u06cc \u0631\u0627 \u0632\u06cc\u0631 \u0647\u062f\u0641\u06cc \u06a9\u0647 \u067e\u0634\u062a\u06cc\u0628\u0627\u0646\u06cc \u0645\u06cc\u200c\u06a9\u0646\u062f \u067e\u06cc\u06a9\u0631\u0628\u0646\u062f\u06cc \u06a9\u0646\u06cc\u062f.",
  "automation.provider_cannot_translate":
    "\u0627\u0631\u0627\u0626\u0647\u200c\u062f\u0647\u0646\u062f\u0647\u0654 \u067e\u06cc\u06a9\u0631\u0628\u0646\u062f\u06cc\u200c\u0634\u062f\u0647 \u0646\u0645\u06cc\u200c\u062a\u0648\u0627\u0646\u062f \u062a\u0631\u062c\u0645\u0647 \u06a9\u0646\u062f. \u0627\u06cc\u0646 \u0645\u0633\u06cc\u0631 \u0631\u0627 \u0628\u0647 \u06cc\u06a9 \u0627\u0631\u0627\u0626\u0647\u200c\u062f\u0647\u0646\u062f\u0647\u0654 \u062a\u0631\u062c\u0645\u0647 \u0648\u0635\u0644 \u06a9\u0646\u06cc\u062f.",
  "automation.provider_unknown": "هیچ ارائه‌دهندهٔ مدلی با نام «{provider}» ثبت نشده است.",
  "automation.provider_not_found": "پیکربندی آن ارائه‌دهندهٔ مدل پیدا نشد.",
  "automation.provider_key_exists": "پیکربندی ارائه‌دهنده‌ای با کلید «{key}» از پیش وجود دارد.",
  "automation.provider_incomplete": "پیکربندی ارائه‌دهنده به کلید، نام، آداپتور و هدف نیاز دارد.",
  "automation.provider_credentials_missing":
    "تا زمانی که همهٔ اعتبارنامه‌های لازم تنظیم نشوند این ارائه‌دهنده فعال نمی‌شود: {fields}.",
  "automation.not_configured":
    "برای {purpose} هیچ ارائه‌دهندهٔ مدلی پیکربندی نشده است؛ چیزی برای ارسال وجود ندارد.",
  "automation.provider_failed":
    "ارائه‌دهندهٔ مدل نتوانست درخواست را کامل کند ({errorClass}). چیزی تغییر نکرد. دوباره تلاش کنید یا پیکربندی ارائه‌دهنده را بررسی کنید.",
  "automation.run_exceeds_hourly_limit":
    "این اجرا به {needed} فراخوانی مدل نیاز دارد و فقط {remaining} فراخوانی از سقف ساعتی باقی مانده است. اجرای کوچک‌تری شروع کنید یا تا گذشت یک ساعت صبر کنید.",
  "automation.disabled":
    "خودکارسازی محتوا در این سامانه خاموش است. تا وقتی خاموش باشد چیزی به ارائه‌دهندهٔ مدل فرستاده نمی‌شود.",
  "automation.rate_limited":
    "در یک ساعت گذشته درخواست‌های بیش از حد به مدل ارسال شده است. صبر کنید یا از مدیر بخواهید سقف را بالا ببرد.",
  // --- the adapters, what they ask for, and trying one (#367) ---------------
  "automation.provider_settings_missing":
    "تا زمانی که همهٔ تنظیمات لازم داده نشوند این ارائه‌دهنده فعال نمی‌شود: {fields}.",
  "automation.adapter.openai_compatible": "سرویس سازگار با OpenAI (مانند OpenAI و OpenRouter)",
  "automation.adapter.http_json": "نشانی‌ای که با قالب JSON خود کوارکینو کار می‌کند",
  "automation.adapter.echo": "پژواک، برای توسعه: چیزی نمی‌فرستد و فقط متن را علامت می‌زند",
  "automation.credential.apiKey": "کلید API",
  "automation.field.base_url": "نشانی API",
  "automation.field_hint.base_url":
    "نشانی‌ای که مستندات سرویس برای API خود داده است، مانند https://openrouter.ai/api/v1 یا https://api.openai.com/v1.",
  "automation.field_shape.web_address":
    "نشانی وب که با http:// یا https:// آغاز شود و پس از مسیرش چیزی نیاید.",
  "automation.field.endpoint": "نشانی مقصد",
  "automation.field_hint.endpoint": "نشانی کاملی که همهٔ درخواست‌ها به آن فرستاده می‌شوند.",
  "automation.field.model": "مدل",
  "automation.field_hint.model":
    "نام مدل، همان‌گونه که سرویس می‌نویسد. برای توصیف تصویر، مدلی لازم است که تصویر را ببیند.",
  "automation.field_hint.model_optional":
    "همراه هر درخواست فرستاده می‌شود؛ برای نشانی‌ای که بیش از یک مدل دارد.",
  "automation.field.timeout": "بیشترین زمان انتظار، به میلی‌ثانیه",
  "automation.field_hint.timeout":
    "چه مدت برای پاسخ صبر شود، پیش از آنکه درخواست ناموفق به شمار آید.",
  "automation.field.price_per_million": "قیمت هر یک میلیون واحد، به کوچک‌ترین واحد پول",
  "automation.field_hint.price_per_million":
    "هزینه‌ای که سرویس برای یک میلیون از واحدهای گزارش‌شده‌اش (معمولاً توکن) می‌گیرد، به کوچک‌ترین واحد ارزی که مصرف با آن ثبت می‌شود. یک قیمت برای متن فرستاده‌شده و پاسخ است. اگر خالی بماند، مصرف ثبت می‌شود و هزینهٔ آن صفر است.",
  "automation.verify_blocked_no_provider":
    "آداپتور این پیکربندی در این سامانه نیست؛ چیزی فرستاده نشد.",
  "automation.verify_blocked_credentials_missing":
    "یکی از اعتبارنامه‌های لازم این سرویس تنظیم نشده است؛ چیزی فرستاده نشد.",
  "automation.verify_blocked_settings_missing":
    "یکی از تنظیمات لازم این سرویس خالی یا نادرست است؛ چیزی فرستاده نشد.",
  "automation.verify_blocked_feature_off":
    "خودکارسازی محتوا در این سامانه خاموش است؛ چیزی فرستاده نشد.",
  "automation.verify_blocked_rate_limited":
    "سقف ساعتی درخواست‌های مدل پر شده است؛ چیزی فرستاده نشد. صبر کنید یا از مدیر بخواهید سقف را بالا ببرد.",
  "automation.verify_failed_auth":
    "سرویس کلید را نپذیرفت. کلید را بررسی کنید و ببینید اجازهٔ استفاده از این مدل را دارد یا نه.",
  "automation.verify_failed_connection": "دسترسی به سرویس ممکن نشد. نشانی را بررسی کنید.",
  "automation.verify_failed_timeout": "سرویس به‌موقع پاسخ نداد.",
  "automation.verify_failed_refused":
    "درخواست پذیرفته نشد. نشانی و نام مدل را بررسی کنید و مطمئن شوید نشانی عمومی است.",
  "automation.verify_failed_rate_limited":
    "سرویس می‌گوید تعداد درخواست‌ها زیاد بوده یا اعتبار حساب تمام شده است.",
  "automation.verify_failed_unavailable":
    "سرویس پاسخ داد که خودش مشکل دارد. بعداً دوباره تلاش کنید.",
  "automation.verify_failed_unusable_answer":
    "پاسخی آمد، اما نه در قالب مورد انتظار. نشانی را بررسی کنید و ببینید مدل برای این کار مناسب است یا نه.",
  "automation.verify_failed_unknown":
    "آزمایش به دلیلی ناشناخته ناموفق بود. جزئیات با همین شناسهٔ پیگیری در گزارش سامانه ثبت شده است.",
  // --- the translation job (T45.2c) -----------------------------------------
  "automation.providers_are_the_instances":
    "سرویس‌های هوش مصنوعی برای کل سامانه‌اند. تنها مدیرِ خودِ سامانه می‌تواند آن‌ها را ببیند یا تغییر دهد.",
  "translation_job.already_active":
    "یک ترجمه به {locales} برای این صفحه از پیش در صف یا در حال اجراست. تا پایان آن صبر کنید.",
  "translation_job.no_targets":
    "زبانی برای ترجمه وجود ندارد — یا همهٔ زبان‌های فعال نسخه دارند یا هیچ زبانی فعال نیست.",
  "translation_job.not_found": "آن کار ترجمه پیدا نشد.",
  "translation_job.nothing_translated_yet":
    "هنوز چیزی ترجمه نشده است، پس چیزی نمی‌تواند کهنه باشد. برای ساختن نخستین نسخه، همهٔ صفحه را ترجمه کنید.",
  "translation_job.published_needs_publish":
    "صفحهٔ یکی از این زبان‌ها روی سایت است و بازنویسی، آن را تا زمان بازبینی از سایت برمی‌دارد. از کسی بخواهید که اجازهٔ انتشار دارد.",
  "translation_job.nothing_stale":
    "چیزی کهنه نشده است — هر فیلدی که ماشین نوشته از همین نسخهٔ فعلی منبع ساخته شده است.",
};
