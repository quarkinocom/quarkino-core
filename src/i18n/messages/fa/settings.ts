/** Persian catalog — settings (M27 T27.9 batch D). */
export const faSettings: Readonly<Record<string, string>> = {
  "settings.setting_not_found": "تنظیم پیدا نشد.",
  "settings.group_cannot_change":
    "یک تنظیم در همان گروهی می‌ماند که ساخته شده: گروه تعیین می‌کند چه کسی می‌تواند آن را بنویسد. به‌جای آن، تنظیم تازه‌ای در گروه دیگر بسازید.",
  "settings.locales_not_a_list":
    'زبان‌های فعال باید فهرستی JSON از کدهای زبان باشند، برای نمونه ["en", "fa"].',
  "settings.term_path_not_a_pattern":
    "مسیر صفحه‌ی واژه باید با / شروع شود و فاصله، ? یا # نداشته باشد.",
  "settings.payment_link_path_invalid":
    "مسیر باید با / شروع شود و جانشین `token` را یک بار داشته باشد و جانشین دیگری نداشته باشد.",
  "settings.term_path_needs_slug": "مسیر صفحه‌ی واژه باید جانشین `slug` را داشته باشد.",
  "settings.term_path_unknown_placeholder":
    "مسیر صفحه‌ی واژه فقط می‌تواند از جانشین‌های `key` و `slug` استفاده کند.",
  "settings.locales_empty": "دست‌کم یک زبان باید فعال بماند.",
  "settings.locales_unknown": "این‌ها زبان‌هایی نیستند که سامانه بشناسد: {codes}.",
  "settings.locales_missing_default":
    "زبان پیش‌فرض ({locale}) باید یکی از زبان‌های فعال باشد. نخست پیش‌فرض را تغییر دهید.",
  "settings.key_belongs_to_its_group":
    "این کلید در گروه {group} تعریف شده و فقط در همان گروه نگه داشته می‌شود.",
  "settings.you_do_not_have_permission_to": "شما اجازهٔ مدیریت آن گروه تنظیمات را ندارید.",
  "settings.a_setting_with_that_key_already": "تنظیمی با این کلید از قبل وجود دارد.",
  "settings.value_out_of_bounds": "این مقدار پذیرفته نیست: {problem}.",
  "settings.image_asset_not_found": "فایل تصویری ارجاع‌شده پیدا نشد.",
  "settings.only_the_instance_may_define_settings":
    "فقط سامانه می‌تواند تنظیمات را تعریف کند. یک سازمان مقدار را عوض می‌کند، نه تعریف را.",
  "settings.this_setting_belongs_to_the_instance":
    "این تنظیم متعلق به سامانه است و سازمان نمی‌تواند آن را بازنویسی کند.",
  "settings.there_is_no_override_at_the_instance":
    "چیزی برای پاک کردن نیست: این مقدار خود سامانه است.",
  "settings.this_organization_has_no_override": "این سازمان چنین بازنویسی‌ای ندارد.",
  "settings.this_setting_holds_a_secret":
    "این تنظیم یک راز است و هرگز نمی‌تواند برای کاربران ناشناس منتشر شود.",
  "settings.this_setting_is_not_on_the_public":
    "این تنظیم در فهرست کلیدهایی که می‌توانند برای کاربران ناشناس منتشر شوند نیست.",
  "settings.a_value_is_required": "مقدار لازم است.",
  "clients.invalid_versions":
    "سطر {line} از نسخه‌های کلاینت خوانا نیست: {problem}. هر سطر: شناسه، حداقل نسخه، نسخه‌ی پیشنهادی، نشانی فروشگاه.",
};
