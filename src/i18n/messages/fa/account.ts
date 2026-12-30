/** Persian catalog — account profile / addresses (M27 T27.6 batch A). */
export const faAccount: Readonly<Record<string, string>> = {
  "account.email_in_use": "این نشانی ایمیل قبلاً استفاده شده است.",
  "account.phone_in_use": "این شمارهٔ تلفن قبلاً استفاده شده است.",
  "account.phone_override_not_your_own":
    "شمارهٔ خودتان را از نمایهٔ خود تغییر دهید، با کدی که به شمارهٔ جدید فرستاده می‌شود.",
  "account.phone_override_is_the_instances":
    "ثبت شماره بدون کد تأیید کار اپراتوری است که از طرف سامانه کار می‌کند، نه از طرف یک سازمان.",
  "account.email_required": "حساب در این سامانه به نشانی ایمیل نیاز دارد.",
  "account.phone_required": "حساب در این سامانه به شمارهٔ تلفن نیاز دارد.",
  "account.identifier_required": "حساب به نشانی ایمیل یا شمارهٔ تلفن نیاز دارد.",
  "account.phone_changed_too_often":
    "شمارهٔ تلفن خود را بیش از حد تغییر داده‌اید. کمی بعد دوباره تلاش کنید.",
  "account.country_unknown": "کد کشور ناشناخته است.",
  // تغییر دومرحله‌ای ایمیل (M34 T34.6b)
  // خروجی داده (#547 T547.3a)
  "account.export_already_pending":
    "خروجی دادهٔ شما هنوز در حال آماده‌سازی است. آماده که شد خبرتان می‌کنیم.",
  "account.export_rate_limited":
    "امروز چند بار درخواست دادهٔ خود را داده‌اید. لطفاً فردا دوباره تلاش کنید.",
  "account.export_not_found": "این پیوند دانلود معتبر نیست.",
  "account.export_already_collected": "این پیوند دانلود قبلاً استفاده شده است.",
  "account.export_expired": "این پیوند دانلود منقضی شده است. می‌توانید خروجی تازه‌ای درخواست کنید.",
  "account.email_invalid": "این نشانی ایمیل معتبر به نظر نمی‌رسد.",
  "account.email_unchanged": "همین نشانی هم‌اکنون روی حساب شماست.",

  // تغییر دومرحله‌ای شماره تلفن (#1086)
  "account.phone_invalid": "این شماره تلفن معتبر به نظر نمی‌رسد.",
  "account.phone_unchanged": "همین شماره هم‌اکنون روی حساب شماست.",
  "account.phone_verification_unavailable":
    "نمی‌توانیم کد تأیید را به این شماره بفرستیم؛ فعلاً امکان تأیید آن نیست.",
  "account.phone_not_set": "شمارهٔ تلفنی روی حساب شما نیست. ابتدا یک شماره اضافه کنید.",
  "account.phone_already_verified": "شمارهٔ تلفن شما پیش‌تر تأیید شده است.",
  "account.phone_code_invalid": "این کد معتبر نیست. بررسی کنید و دوباره تلاش کنید.",

  // ترجیحات (M34 T34.6a)
  "account.preference_invalid": "برخی از این ترجیحات ذخیره نشد.",
  "account.preference_unknown": "چنین ترجیحی وجود ندارد.",
  "account.preference_type": "پاسخ این ترجیح فقط بله یا خیر است.",
  "account.preference.order_updates": "به‌روزرسانی‌های ارسال",
  "account.preference.order_updates_hint":
    "ایمیل در مراحل آماده‌سازی، تحویل به پست و رسیدن سفارش. رسید خرید، لغو سفارش و بازپرداخت " +
    "همیشه ارسال می‌شود.",
  "account.preference.community_replies": "پاسخ به نوشته‌های شما",
  "account.preference.community_replies_hint":
    "ایمیل وقتی کسی به دیدگاه یا نظر شما پاسخ می‌دهد، و وقتی نوشتهٔ شما منتشر می‌شود.",
  "account.merge_blocked":
    "این دو حساب فعلاً قابل ادغام نیستند ({reason}). چیزی تغییر نکرد؛ پس از رفع آن می‌توان دوباره درخواست کرد.",
  "account.merge_refused": "این دو حساب ادغام نمی‌شوند ({reason}).",
  "account.merge_reason_required": "دلیل ادغام این دو حساب را بنویسید، حداکثر در ۵۰۰ نویسه.",
  "address.not_found": "نشانی پیدا نشد.",
  "address.location_incomplete": "موقعیت روی نقشه هم عرض جغرافیایی می‌خواهد و هم طول جغرافیایی.",
};
