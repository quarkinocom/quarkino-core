/** Persian catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const faContentSettingLabels: Readonly<Record<string, string>> = {
  "content_setting.automation_actor_calls_per_hour.label":
    "فراخوانی‌های دستیار که یک اپراتور برای هر کنش در ساعت می‌تواند بکند",
  "content_setting.automation_breaker_cooldown_seconds.label":
    "ثانیه‌ها پیش از آزمودن دوبارهٔ قطع‌کنندهٔ باز (۱ یا بیشتر)",
  "content_setting.automation_breaker_threshold.label":
    "قطعی‌های پیاپی ارائه‌دهنده که قطع‌کنندهٔ آن را باز می‌کند (۱ یا بیشتر)",
  "content_setting.automation_instance_calls_per_hour.label":
    "فراخوانی‌های دستیار که کل سامانه در ساعت می‌تواند بکند",
  "content_setting.automation_rate_alert_calls.label":
    "هشدار به عملیات وقتی فراخوانی‌های دستیار در بازه از این بگذرد (۱ یا بیشتر)",
  "content_setting.automation_rate_alert_window_minutes.label": "بازهٔ آن هشدار (دقیقه، ۱ یا بیشتر)",
  "content_setting.automation_spend_alert_minor.label":
    "هشدار به عملیات وقتی هزینهٔ دستیار در یک ماه از این بگذرد (کوچک‌ترین واحد ارز مصرف؛ ۰ یعنی هرگز)",
  "content_setting.automation_usage_currency.label":
    "ارزی که هزینهٔ دستیار با آن گزارش می‌شود (سه حرف)",
  "content_setting.automation_voice.label":
    "لحنی که دستیار به آن می‌نویسد، برای همهٔ زبان‌ها (تا ۱۰۰۰ نویسه؛ خالی یعنی لحن خنثی)",
  "content_setting.bulk_translate_max_entries.label":
    "بیشترین نوشته‌هایی که یک ترجمهٔ گروهی می‌تواند برگزیند (۱ یا بیشتر)",
  "content_setting.content_version_keep.label": "شمار نسخه‌های نگه‌داشته برای هر نوشته",
  "content_setting.group.automation": "خودکارسازی",
  "content_setting.group.frontend": "ویترین",
  "content_setting.group.search": "جست‌وجو",
  "content_setting.group.seo": "سئو",
  "content_setting.group.visits": "بازدیدها",
  "content_setting.not_found_max_paths.label":
    "نشانی‌های شکستهٔ متمایزی که پیش از اجرای پاک‌سازی گرد می‌آیند (۱۰ یا بیشتر)",
  "content_setting.not_found_resurface_after_hits.label":
    "بازدیدهایی که نشانی شکستهٔ کنارگذاشته را به صف برمی‌گرداند (۰ یعنی هرگز)",
  "content_setting.redirect_allowed_hosts.label":
    "میزبان‌های بیرونی که تغییرمسیر می‌تواند به آن‌ها اشاره کند (هر خط یکی یا با ویرگول)",
  "content_setting.revalidate_allow_private_network.label":
    "ویترین روی شبکهٔ خصوصی است (وب‌هوک بازسازی اجازه می‌یابد به آن برسد)",
  "content_setting.revalidate_webhook_url.label": "نشانی وب‌هوک بازسازی ویترین",
  "content_setting.robots_allow.label": "مسیرهای مجاز برای ربات‌ها (هر خط یکی)",
  "content_setting.robots_disallow.label": "مسیرهای ممنوع برای ربات‌ها (هر خط یکی)",
  "content_setting.search_provider.label":
    "موتور جست‌وجو (کلید یک ارائه‌دهندهٔ جست‌وجو؛ `postgres` درونی است)",
  "content_setting.seo_default_description.label": "توضیح متای پیش‌فرض",
  "content_setting.seo_default_og_image.label": "تصویر پیش‌فرض Open Graph",
  "content_setting.seo_default_title.label": "عنوان پیش‌فرض صفحه",
  "content_setting.seo_title_template.label": "الگوی عنوان (%s یعنی عنوان صفحه)",
  "content_setting.seo_twitter_handle.label": "نام کاربری توییتر/ایکس (مثلاً «@brand»)",
  "content_setting.slug_transliteration.label": "برگردان نامک برای عنوان‌های غیرلاتین",
  "content_setting.slug_transliteration.option.keep":
    "نگه‌داشتن خط، هر خطی (در نشانی رمزگذاری می‌شود)",
  "content_setting.slug_transliteration.option.latin":
    "برگردان به لاتین (CJK به پین‌یین، خط عربی به همخوان‌ها)",
  "content_setting.slug_transliteration.option.strip":
    "حذف (نویسه‌های غیرلاتین کنار گذاشته می‌شوند)",
  "content_setting.payment_link_path.label":
    "صفحه‌ای از سایت فروشگاه که لینک پرداخت در آن باز می‌شود (مثلاً ‎/pay/{token}‎)",
  "content_setting.storefront_url.label": "نشانی عمومی ویترین (مثلاً https://example.com)",
  "content_setting.storefront_return_origins.label":
    "نشانی‌های دیگری که پرداخت‌کننده پس از پرداخت می‌تواند به آن‌ها برگردد (در هر سطر یک مبدأ)",
  "content_setting.term_path_pattern.label":
    "مسیر عمومی صفحهٔ یک دسته ({key} و {slug}، مثلاً /{key}/{slug})؛ با تغییر آن برای هر طبقه‌بندی یک قاعدهٔ تغییرمسیر نوشته می‌شود و نشانی‌های پیشین دسته‌ها همچنان کار می‌کنند",
  "content_setting.translation_review_required.label": "بازبینی انسانی ترجمه‌های ماشینی لازم باشد",
  "content_setting.visit_aggregation_batch_days.label":
    "روزهایی که یک اجرای تجمیع می‌تواند در بر بگیرد (۱ تا ۹۰)",
  "content_setting.visit_dedupe_window_minutes.label":
    "دقیقه‌هایی که یک خواننده برای یک قطعه یک بار شمرده می‌شود (۱ یا بیشتر، و نه فراتر از چرخش نمک)",
  "content_setting.visit_retention_days.label":
    "روزهایی که ردیف خام بازدید نگه داشته می‌شود (۱ یا بیشتر)",
  "content_setting.visit_salt_rotation_days.label":
    "روزهایی که هش بازدیدکنندهٔ ناشناس بازسازی‌پذیر می‌ماند (۱ تا ۳۶۵)",
  "content_setting.visit_trending_window_days.label":
    "روزهایی که «پرطرفدار» به عقب نگاه می‌کند (۱ تا ۹۰، و نه فراتر از نگه‌داری)",
  // The settings declared beside the main list: the security engine's, the ops
  // notifications' and the secrets the instance mints (#221).
  "content_setting.content_preview_secret.label":
    "کلید محرمانهٔ پیش‌نمایش محتوا (خودکار ساخته می‌شود)",
  "content_setting.revalidate_webhook_secret.label":
    "کلید محرمانهٔ وب‌هوک تازه‌سازی (خودکار ساخته می‌شود)",
  "content_setting.storefront_url.search_words": "دامنه, آدرس سایت, لینک سایت",
  "content_setting.seo_default_title.search_words": "گوگل, سئو, عنوان گوگل",
  "content_setting.seo_default_description.search_words": "گوگل, سئو, توضیح گوگل",
  "content_setting.robots_disallow.search_words": "گوگل, موتور جست‌وجو, ایندکس",
};
