/**
 * Persian catalog — the glossary and translation economics (M61).
 */
export const faGlossary: Readonly<Record<string, string>> = {
  "glossary.term_invalid": "واژهٔ واژه‌نامه باید بین ۱ تا ۲۰۰ نویسه باشد.",
  "glossary.target_locale_not_enabled":
    "مقصد واژه‌نامه باید زبانی باشد که این سامانه فعال کرده است ({locales}).",
  "glossary.term_exists": "این سازمان از قبل برای این واژه مدخلی در واژه‌نامه دارد.",
  "glossary.not_found": "آن مدخل واژه‌نامه پیدا نشد.",
  "glossary.import_too_large":
    "درون‌ریزی واژه‌نامه هر بار حداکثر ۵۰۰ ردیف را می‌پذیرد. فایل را تقسیم کنید و بخش‌ها را جداگانه وارد کنید.",
  // --- suggestion verdicts (T61.4) -----------------------------------------
  "automation.usage_not_found": "آن فراخوانی مدل در میان فراخوانی‌های خودتان پیدا نشد.",
  // --- bulk translation (T61.6) --------------------------------------------
  "translation_bulk.too_many":
    "ترجمهٔ گروهی هر بار حداکثر {max} نوشته را می‌پذیرد. انتخاب را تقسیم کنید.",
  "translation_bulk.already_running":
    "این نوشته‌ها همین حالا در حال ترجمه‌اند. تا پایان آن اجرا صبر کنید.",
  "translation_bulk.published_needs_publish":
    "هیچ‌یک از این صفحه‌ها را شما نمی‌توانید ترجمه کنید: نسخه‌ای از آن روی سایت است و بازنویسی، آن را تا زمان بازبینی از سایت برمی‌دارد. از کسی بخواهید که اجازهٔ انتشار دارد.",
  "translation_bulk.nothing_to_do":
    "همهٔ نوشته‌های انتخاب‌شده قبلاً به زبان‌های خواسته‌شده ترجمه شده‌اند. چیزی خریداری نمی‌شود.",
  "translation_bulk.providers_unavailable":
    "هیچ‌یک از سرویس‌دهنده‌های ترجمه اکنون در دسترس نیستند. اجرا رد شد تا در صف شکست نخورد.",
  "translation_bulk.not_found": "آن اجرای ترجمهٔ گروهی پیدا نشد.",
  "translation_bulk.quote_expired":
    "قیمت میان برآورد و این درخواست تغییر کرده است ({moved}): به شما {quotedCostMinor} برای " +
    "{quotedUnits} نویسه اعلام شده بود و اکنون {costMinor} برای {units} است ({currencyCode}). " +
    "چیزی آغاز نشد. برآورد را دوباره بگیرید و رقم تازه را تأیید کنید.",
  "translation_review.nothing_to_review": "این نوشته فیلد ماشینیِ در انتظار بازبینی ندارد.",
};
