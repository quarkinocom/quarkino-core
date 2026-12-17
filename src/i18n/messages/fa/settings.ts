/** Persian catalog — settings (M27 T27.9 batch D). */
export const faSettings: Readonly<Record<string, string>> = {
  "settings.setting_not_found": "تنظیم یافت نشد.",
  "settings.key_belongs_to_its_group":
    "این کلید در گروه {group} تعریف شده و نمی‌توان آن را به گروهی برد که با مجوز دیگری محافظت می‌شود.",
  "settings.you_do_not_have_permission_to": "شما اجازهٔ مدیریت آن گروه تنظیمات را ندارید.",
  "settings.a_setting_with_that_key_already": "تنظیمی با این کلید از قبل وجود دارد.",
  "settings.value_out_of_bounds": "این مقدار پذیرفته نیست: {problem}.",
  "settings.image_asset_not_found": "فایل تصویری ارجاع‌شده یافت نشد.",
  "settings.only_the_instance_may_define_settings":
    "فقط اینستنس می‌تواند تنظیمات را تعریف کند. یک سازمان مقدار را عوض می‌کند، نه تعریف را.",
  "settings.this_setting_belongs_to_the_instance":
    "این تنظیم متعلق به اینستنس است و سازمان نمی‌تواند آن را بازنویسی کند.",
  "settings.there_is_no_override_at_the_instance":
    "چیزی برای پاک کردن نیست: این مقدار خود اینستنس است.",
  "settings.this_organization_has_no_override": "این سازمان چنین بازنویسی‌ای ندارد.",
  "settings.this_setting_holds_a_secret":
    "این تنظیم یک راز است و هرگز نمی‌تواند برای کاربران ناشناس منتشر شود.",
  "settings.this_setting_is_not_on_the_public":
    "این تنظیم در فهرست کلیدهایی که می‌توانند برای کاربران ناشناس منتشر شوند نیست.",
  "settings.a_value_is_required": "مقدار لازم است.",
  "clients.invalid_versions":
    "سطر {line} از نسخه‌های کلاینت خوانا نیست: {problem}. هر سطر: شناسه، حداقل نسخه، نسخه‌ی پیشنهادی، نشانی فروشگاه.",
};
