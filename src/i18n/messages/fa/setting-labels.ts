/** Persian catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const faKernelSettingLabels: Readonly<Record<string, string>> = {
  "kernel_setting.address_division_depth.label": "یک نشانی چه اندازه دقیق مکان را می‌پرسد",
  "kernel_setting.address_division_depth.option.CITY": "شهر",
  "kernel_setting.address_division_depth.option.NEIGHBOURHOOD": "محله",
  "kernel_setting.address_division_depth.option.PROVINCE": "استان",
  "kernel_setting.address_division_required.label": "نشانی باید مکانش را نام ببرد",
  "kernel_setting.auth_account_merge.label":
    "ادغام دو حسابی که یک نفر ثابت می‌کند مال اوست، بی اپراتور",
  "kernel_setting.auth_account_merge.option.off": "خاموش",
  "kernel_setting.auth_account_merge.option.on_verified_identifier": "با یک شناسهٔ تأییدشده",
  "kernel_setting.auth_default_calling_code.label":
    "پیش‌شمارهٔ کشور برای شماره‌ای که به شکل داخلی نوشته شود (رقم، مانند 98)",
  "kernel_setting.auth_google_enabled.label": "پیشنهاد ورود با گوگل",
  "kernel_setting.auth_identifiers.label":
    "آنچه یک نفر برای ورود می‌تواند بنویسد (`email`، `phone`، `username`؛ با ویرگول)",
  "kernel_setting.auth_identity_providers_creating_accounts.label":
    "ارائه‌دهندگان هویتی که نخستین ورودشان می‌تواند حساب بسازد (کلیدها با ویرگول)",
  "kernel_setting.auth_methods.label":
    "روش‌های ورود پیشنهادی (`otp`، `google`، `password`؛ با ویرگول)",
  "kernel_setting.auth_otp_code_length.label": "طول کد یک‌بارمصرف (۴ تا ۸ رقم)",
  "kernel_setting.auth_otp_code_ttl_seconds.label": "مدت اعتبار کد یک‌بارمصرف (۶۰ تا ۹۰۰ ثانیه)",
  "kernel_setting.auth_otp_identifiers.label":
    "جایی که کد یک‌بارمصرف می‌تواند فرستاده شود (`email`، `phone`؛ با ویرگول)",
  "kernel_setting.auth_otp_max_attempts.label": "شمار تلاش‌های مجاز برای کد یک‌بارمصرف (۳ تا ۱۰)",
  "kernel_setting.auth_otp_resend_after_seconds.label":
    "انتظار پیش از درخواست کدی دیگر (۰، یا ۳۰ تا ۳۰۰ ثانیه)",
  "kernel_setting.auth_password_breach_check.label": "رد رمز عبوری که لو رفتنش دانسته است",
  "kernel_setting.auth_password_expiry_days.label":
    "روزها تا رمز عبور باید عوض شود (۰ تا ۳۶۵۰؛ ۰ یعنی هرگز)",
  "kernel_setting.auth_password_max_length.label":
    "بلندترین رمز عبور (۸ تا ۱۰۲۴، و نه کمتر از کوتاه‌ترین)",
  "kernel_setting.auth_password_min_length.label":
    "کوتاه‌ترین رمز عبور (۸ تا ۲۵۶؛ بالا می‌رود، هرگز کمتر از ۸ نمی‌شود)",
  "kernel_setting.auth_password_require_classes.label":
    "رمز عبور به یک حرف کوچک، یک حرف بزرگ، یک رقم و یک نماد نیاز دارد",
  "kernel_setting.auth_password_reuse_window.label":
    "رمزهای عبور پیشین که دوباره به کار نمی‌روند (۰ تا ۲۴؛ ۰ یعنی بی‌بررسی)",
  "kernel_setting.auth_refresh_reuse_seconds.label":
    "ثانیه‌هایی که توکن تازه‌سازیِ چرخیده می‌تواند برای همان جانشین دوباره به کار رود (۰ تا ۶۰؛ ۰ یعنی خاموش)",
  "kernel_setting.auth_registration_open.label": "نخستین ورود می‌تواند حساب بسازد",
  "kernel_setting.auth_required_identifiers.label":
    "آنچه هر حساب باید داشته باشد (`email`، `phone`؛ با ویرگول)",
  "kernel_setting.auth_session_idle_days.label":
    "روزهایی که نشست بی‌استفاده معتبر می‌ماند (۱ تا ۳۶۵؛ خالی یعنی مقدار محیط)",
  "kernel_setting.auth_session_max_days.label":
    "روزهایی که نشست، هر چه فعال باشد، می‌ماند (۰، یا ۱ تا ۳۶۵۰؛ خالی یعنی بی‌پایان)",
  "kernel_setting.checkout_terms_document.label":
    "سندی که پرداخت با آن موافقت می‌کند (کلید؛ خالی یعنی هیچ)",
  "kernel_setting.client_versions.label":
    "نسخه‌های برنامه‌ها (هر خط یکی: شناسه، کمینه، پیشنهادی، نشانی فروشگاه)",
  "kernel_setting.consent_doc_version.label":
    "نسخهٔ کنونی شرایط و حریم خصوصی (روی سفارش‌ها ثبت می‌شود)",
  "kernel_setting.contact_email.label": "ایمیل تماس",
  "kernel_setting.contact_phone.label": "تلفن تماس",
  "kernel_setting.copyright_text.label": "حق نشر",
  "kernel_setting.default_locale.label": "زبان پیش‌فرض",
  "kernel_setting.exchange_rate_max_age_days.label": "هشدار وقتی نرخی قدیمی‌تر است از (روز)",
  "kernel_setting.exchange_rate_provider.label": "منبع نرخ ارز",
  "kernel_setting.exchange_rate_provider.option.ecb": "بانک مرکزی اروپا (روزانه)",
  "kernel_setting.exchange_rate_provider.option.manual": "واردشده به دست یک مدیر",
  "kernel_setting.export_file_retention_days.label":
    "روزهایی که فایل خروجیِ ساخته‌شده قابل دریافت می‌ماند (۱ یا بیشتر)",
  "kernel_setting.favicon.label": "نماد سایت",
  "kernel_setting.font_family.label": "قلم اصلی",
  "kernel_setting.gated_download_bind_ip.label": "بستن پیوند دانلود محافظت‌شده به IP درخواست‌کننده",
  "kernel_setting.gated_download_ttl_hours.label": "عمر پیوند دانلود محافظت‌شده (ساعت)",
  "kernel_setting.governing_law.label": "قانون حاکم",
  "kernel_setting.group.auth": "ورود",
  "kernel_setting.group.branding": "برند",
  "kernel_setting.group.clients": "برنامه‌های کاربر",
  "kernel_setting.group.commerce": "فروشگاه",
  "kernel_setting.group.contact": "تماس",
  "kernel_setting.group.general": "عمومی",
  "kernel_setting.group.instance": "سامانه",
  "kernel_setting.group.legal": "حقوقی",
  "kernel_setting.group.locales": "زبان‌ها",
  "kernel_setting.group.media": "رسانه",
  "kernel_setting.group.notifications": "اعلان‌ها",
  "kernel_setting.group.realtime": "اتصال‌های زنده",
  "kernel_setting.group.security": "امنیت",
  "kernel_setting.group.social": "شبکه‌های اجتماعی",
  "kernel_setting.i18n_active_locales.label": "زبان‌های فعال (آرایهٔ JSON کدهای زبان‌های فعال)",
  "kernel_setting.i18n_default_locale.label": "زبان پیش‌فرض (باید یکی از زبان‌های فعال باشد)",
  "kernel_setting.impersonation_notify_customer.label":
    "آگاه‌کردن مشتری از این‌که پشتیبانی به جای او وارد شده",
  "kernel_setting.instagram_url.label": "اینستاگرام",
  "kernel_setting.instance_calendar.label": "تقویم سامانه",
  "kernel_setting.instance_calendar.option.gregory": "میلادی",
  "kernel_setting.instance_calendar.option.persian": "خورشیدی (جلالی)",
  "kernel_setting.instance_display_name.label": "نام نمایشی سامانه (فقط توسعه‌دهنده یا مالک)",
  "kernel_setting.legal_address.label": "نشانی ثبت‌شده (برای فاکتورها)",
  "kernel_setting.legal_city.label": "شهر",
  "kernel_setting.legal_country_code.label": "کد کشور",
  "kernel_setting.legal_document_retention_years.label": "نگه‌داری سندهای مالی به مدت (سال)",
  "kernel_setting.legal_name.label": "نام قانونی",
  "kernel_setting.legal_phone.label": "تلفن",
  "kernel_setting.legal_postal_code.label": "کد پستی",
  "kernel_setting.logo.label": "لوگو",
  "kernel_setting.maintenance_message.label":
    "پیام نگهداری که برنامه‌ها نشان می‌دهند (خالی یعنی هیچ)",
  "kernel_setting.media_orphan_purge_enabled.label":
    "حذف فایل‌های عمومیِ بی‌استفاده پس از مهلت بی‌صاحبی، روزی یک دسته",
  "kernel_setting.media_private_link_ttl_seconds.label":
    "مدت اعتبار پیوند یک فایل خصوصی (۳۰ تا ۶۰۰ ثانیه)",
  "kernel_setting.media_scan_enabled.label":
    "بررسی فایل‌های بارگذاری‌شده برای بدافزار پیش از ارائه",
  "kernel_setting.media_scan_host.label": "میزبان ویروس‌یاب (ClamAV)",
  "kernel_setting.media_scan_port.label": "درگاه ویروس‌یاب (ClamAV)",
  "kernel_setting.notifications_breaker_cooldown_seconds.label":
    "ثانیه‌ها پیش از آزمودن دوبارهٔ قطع‌کنندهٔ باز (۱ یا بیشتر)",
  "kernel_setting.notifications_breaker_threshold.label":
    "قطعی‌های پیاپی کانال که قطع‌کنندهٔ آن را باز می‌کند (۱ یا بیشتر)",
  "kernel_setting.notifications_channel_max_attempts.label":
    "تلاش‌های تحویل برای هر پیام (خالی یعنی آنچه افزونه‌اش اعلام کرده)",
  "kernel_setting.notifications_channel_max_attempts_chat.label":
    "تلاش‌های تحویل برای هر پیام، فقط برای گونهٔ گفتگو (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_max_attempts_email.label":
    "تلاش‌های تحویل برای هر پیام، فقط برای گونهٔ ایمیل (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_max_attempts_inbox.label":
    "تلاش‌های تحویل برای هر پیام، فقط برای گونهٔ صندوق (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_max_attempts_push.label":
    "تلاش‌های تحویل برای هر پیام، فقط برای گونهٔ اعلان فوری (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_max_attempts_sms.label":
    "تلاش‌های تحویل برای هر پیام، فقط برای گونهٔ پیامک (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_per_window.label":
    "ارسال‌هایی که یک کانال در هر بازه می‌تواند بکند (خالی یعنی آنچه افزونه‌اش اعلام کرده)",
  "kernel_setting.notifications_channel_rate_per_window_chat.label":
    "ارسال‌هایی که یک کانال در هر بازه می‌تواند بکند، فقط برای گونهٔ گفتگو (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_per_window_email.label":
    "ارسال‌هایی که یک کانال در هر بازه می‌تواند بکند، فقط برای گونهٔ ایمیل (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_per_window_inbox.label":
    "ارسال‌هایی که یک کانال در هر بازه می‌تواند بکند، فقط برای گونهٔ صندوق (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_per_window_push.label":
    "ارسال‌هایی که یک کانال در هر بازه می‌تواند بکند، فقط برای گونهٔ اعلان فوری (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_per_window_sms.label":
    "ارسال‌هایی که یک کانال در هر بازه می‌تواند بکند، فقط برای گونهٔ پیامک (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_window_seconds.label":
    "بازهٔ نرخ یک کانال به ثانیه (خالی یعنی آنچه افزونه‌اش اعلام کرده)",
  "kernel_setting.notifications_channel_rate_window_seconds_chat.label":
    "بازهٔ نرخ یک کانال به ثانیه، فقط برای گونهٔ گفتگو (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_window_seconds_email.label":
    "بازهٔ نرخ یک کانال به ثانیه، فقط برای گونهٔ ایمیل (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_window_seconds_inbox.label":
    "بازهٔ نرخ یک کانال به ثانیه، فقط برای گونهٔ صندوق (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_window_seconds_push.label":
    "بازهٔ نرخ یک کانال به ثانیه، فقط برای گونهٔ اعلان فوری (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_channel_rate_window_seconds_sms.label":
    "بازهٔ نرخ یک کانال به ثانیه، فقط برای گونهٔ پیامک (خالی یعنی تنظیم بالا)",
  "kernel_setting.notifications_metered_kill_switch.label": "توقف هم‌زمان همهٔ کانال‌های هزینه‌دار",
  "kernel_setting.notifications_quiet_hours_end.label":
    "ساعتی که پایان می‌یابد (۰ تا ۲۳؛ خالی یعنی بی‌ساعت آرام)",
  "kernel_setting.notifications_quiet_hours_start.label":
    "ساعتی که شب بی‌یادآوری آغاز می‌شود (۰ تا ۲۳؛ خالی یعنی بی‌ساعت آرام)",
  "kernel_setting.notifications_quiet_hours_timezone.label": "منطقهٔ زمانی ساعت‌های آرام (نام IANA)",
  "kernel_setting.notifications_rate_alert_sends.label":
    "هشدار به عملیات وقتی ارسال‌ها در بازه از این بگذرد (۱ یا بیشتر)",
  "kernel_setting.notifications_rate_alert_window_minutes.label":
    "بازهٔ آن هشدار (دقیقه، ۱ یا بیشتر)",
  "kernel_setting.notifications_reminder_cap_per_window.label":
    "یادآوری‌هایی که به یک نفر در هر بازه فرستاده می‌شود (۱ یا بیشتر)",
  "kernel_setting.notifications_reminder_cap_window_hours.label": "آن بازه به ساعت (۱ یا بیشتر)",
  "kernel_setting.notifications_spend_alert_minor.label":
    "هشدار به عملیات وقتی هزینهٔ پیام‌ها در یک ماه از این بگذرد (کوچک‌ترین واحد ارز مصرف؛ ۰ یعنی هرگز)",
  "kernel_setting.notifications_tracking_base_url.label":
    "نشانی عمومی‌ای که پیوندهای پیگیری روی آن ساخته می‌شوند (خالی پیگیری را خاموش می‌کند)",
  "kernel_setting.notifications_usage_currency.label":
    "ارزی که هزینهٔ پیام‌ها با آن گزارش می‌شود (سه حرف)",
  "kernel_setting.og_image.label": "تصویر اشتراک‌گذاری در شبکه‌های اجتماعی",
  "kernel_setting.organization_members_reach_admin.label":
    "اعضایی که با نقش دعوت شده‌اند می‌توانند به پنل مدیریت وارد شوند",
  "kernel_setting.orphan_asset_grace_days.label":
    "روزهایی که فایل باید بی‌استفاده مانده باشد تا بی‌صاحب شمرده شود (۱ یا بیشتر)",
  "kernel_setting.pinterest_url.label": "پینترست",
  "kernel_setting.primary_color.label": "رنگ اصلی برند (کد رنگ، مثل #1A2B3C)",
  "kernel_setting.realtime_heartbeat_seconds.label":
    "فرستادن پیام زنده‌بودن روی اتصال زندهٔ بیکار هر (ثانیه، ۱ تا ۱۲۰)",
  "kernel_setting.realtime_max_connection_minutes.label":
    "پایان‌دادن اتصال زنده، تا برنامه دوباره بازش کند، پس از (دقیقه، ۱ تا ۱۴۴۰)",
  "kernel_setting.realtime_max_connections_per_process.label":
    "بیشترین اتصال‌های زندهٔ یک فرایند API (۱ تا ۱۰۰۰۰۰)",
  "kernel_setting.realtime_max_connections_per_user.label":
    "اتصال‌های زنده‌ای که یک نفر هم‌زمان می‌تواند داشته باشد (۱ تا ۱۰۰۰)",
  "kernel_setting.realtime_max_topics_per_connection.label":
    "موضوع‌هایی که یک اتصال زنده می‌تواند داشته باشد (۱ تا ۱۶)",
  "kernel_setting.realtime_recheck_seconds.label":
    "بررسی دوبارهٔ این‌که چه کسی اتصال زنده را می‌خواند هر (ثانیه، ۱ تا ۳۶۰۰)",
  "kernel_setting.registration_number.label": "شمارهٔ ثبت شرکت",
  "kernel_setting.reports_timezone.label": "منطقهٔ زمانی گزارش‌ها (IANA، مثلاً Asia/Tehran)",
  "kernel_setting.secondary_color.label": "رنگ دوم برند (کد رنگ، مثل #1A2B3C)",
  "kernel_setting.site_title.label": "عنوان سایت",
  "kernel_setting.support_read_retention_days.label":
    "روزهایی که سابقهٔ دیدن دادهٔ کسی به دست اپراتور نگه داشته می‌شود (۱ یا بیشتر)",
  "kernel_setting.tagline.label": "شعار",
  "kernel_setting.text_direction.label": "جهت متن",
  "kernel_setting.text_direction.option.ltr": "چپ‌به‌راست",
  "kernel_setting.text_direction.option.rtl": "راست‌به‌چپ",
  "kernel_setting.tiktok_url.label": "تیک‌تاک",
  "kernel_setting.upload_grant_daily_limit_per_actor.label":
    "مجوزهای بارگذاری مستقیمی که به یک اپراتور در روز داده می‌شود",
  "kernel_setting.upload_grant_daily_limit_per_organization.label":
    "مجوزهای بارگذاری مستقیمی که به یک سازمان در روز داده می‌شود",
  "kernel_setting.upload_grant_sweep_grace_hours.label":
    "ساعت‌ها پس از انقضا تا شیء بارگذاریِ تأییدنشده حذف شود",
  "kernel_setting.vat_number.label": "شمارهٔ مالیات بر ارزش افزوده",
  // The settings declared beside the main list: the security engine's, the ops
  // notifications' and the secrets the instance mints (#221).
  "kernel_setting.two_factor_policy.label":
    "ورود دومرحله‌ای برای هر نقش (JSON: `off` | `optional` | `required`)",
  "kernel_setting.two_factor_issuer.label":
    "نامی که برنامهٔ تأیید هویت برای ورود دومرحله‌ای نشان می‌دهد",
  "kernel_setting.security_max_failures.label": "قفل حساب: چند تلاش ناموفق پیش از قفل",
  "kernel_setting.security_lockout_minutes.label": "قفل حساب: بازهٔ زمانی (دقیقه)",
  "kernel_setting.security_log_retention_days.label": "نگه‌داری سابقهٔ تلاش‌های ورود (روز، GDPR)",
  "kernel_setting.security_data_export_ttl_hours.label":
    "خروجی داده‌ها: چه مدت فایل قابل دریافت می‌ماند (ساعت)",
  "kernel_setting.security_trusted_device_days.label": "اعتبار دستگاه مورد اعتماد (روز)",
  "kernel_setting.security_step_up_max_age_minutes.label": "اعتبار تأیید دوبارهٔ هویت (دقیقه)",
  "kernel_setting.security_step_up_phone_cooldown_hours.label":
    "تأیید دوباره با کد به تلفن: چند ساعت پس از تأیید شماره، یا آخرین تغییرش اگر دیرتر باشد، به حساب می‌آید",
  "kernel_setting.sign_in_risk_admin.label": "ورود مشکوک: اپراتورها",
  "kernel_setting.sign_in_risk_admin.option.OFF": "خاموش — نشانه‌ها بررسی نمی‌شوند",
  "kernel_setting.sign_in_risk_admin.option.NOTIFY":
    "خبر دادن — به صاحب حساب خبر می‌دهد و هرگز جلوی ورود را نمی‌گیرد",
  "kernel_setting.sign_in_risk_admin.option.CHALLENGE":
    "پرسش — وقتی کسی رمز را حدس می‌زد، مرحلهٔ دوم خواسته می‌شود",
  "kernel_setting.sign_in_risk_customer.label": "ورود مشکوک: مشتری‌ها",
  "kernel_setting.sign_in_risk_customer.option.OFF": "خاموش — نشانه‌ها بررسی نمی‌شوند",
  "kernel_setting.sign_in_risk_customer.option.NOTIFY":
    "خبر دادن — به صاحب حساب خبر می‌دهد و هرگز جلوی ورود را نمی‌گیرد",
  "kernel_setting.sign_in_risk_customer.option.CHALLENGE":
    "پرسش — وقتی کسی رمز را حدس می‌زد، مرحلهٔ دوم خواسته می‌شود",
  "kernel_setting.security_pow_after_failures.label":
    "مقابله با ربات: چند تلاش ناموفق پیش از آزمون اثبات کار (PoW)",
  "kernel_setting.security_pow_difficulty.label":
    "مقابله با ربات: سختی آزمون اثبات کار (تعداد بیت‌های صفر آغازین)",
  "kernel_setting.security_captcha_provider.label": "سرویس CAPTCHA (خالی یعنی آزمون اثبات کار)",
  "kernel_setting.security_captcha_secret.label": "کلید محرمانهٔ سرویس CAPTCHA",
  "kernel_setting.security_webauthn_rp_id.label": "شناسهٔ WebAuthn (دامنهٔ این سامانه)",
  "kernel_setting.security_webauthn_origin.label": "مبدأ WebAuthn (https://دامنهٔ-شما)",
  "kernel_setting.security_idempotency_retention_days.label":
    "Idempotency-Key: چه مدت یک کلید و پاسخ آن به یاد می‌ماند (روز)",
  "kernel_setting.ops_notification_emails.label": "ایمیل‌های اعلان فنی",
  "kernel_setting.i18n_ops_locale.label": "زبان اعلان‌های فنی",
  "kernel_setting.i18n_missing_default_locale_alert.label":
    "وقتی چیزی بدون نسخهٔ زبان پیش‌فرض منتشر شد، به تیم فنی خبر بده",
  "kernel_setting.export_quota_rows.label":
    "وقتی اپراتوری در این بازه بیش از این تعداد ردیف خروجی گرفت، به تیم فنی خبر بده",
  "kernel_setting.export_quota_period_days.label":
    "بازهٔ گردانی که سقف خروجی در آن سنجیده می‌شود (روز)",
  "kernel_setting.address_hash_key.label": "کلید درهم‌سازی نشانی IP (خودکار ساخته می‌شود)",
  "kernel_setting.media_link_key.label": "کلید امضای پیوند فایل‌های خصوصی (خودکار ساخته می‌شود)",
  "kernel_setting.logo.search_words": "نشان, آرم, لوگوی سایت, عکس فروشگاه",
  "kernel_setting.favicon.search_words": "آیکون, آیکون مرورگر, فاوآیکون",
  "kernel_setting.site_title.search_words": "نام سایت, اسم سایت, نام فروشگاه, اسم فروشگاه",
  "kernel_setting.tagline.search_words": "شعار فروشگاه, توضیح کوتاه",
  "kernel_setting.og_image.search_words": "عکس اشتراک‌گذاری, پیش‌نمایش لینک, تلگرام, واتساپ",
  "kernel_setting.primary_color.search_words": "رنگ سایت, رنگ اصلی, تم",
  "kernel_setting.contact_phone.search_words": "شماره تلفن, شماره تماس, موبایل",
  "kernel_setting.contact_email.search_words": "ایمیل فروشگاه, پست الکترونیکی",
  "kernel_setting.instagram_url.search_words": "شبکه اجتماعی, اینستا, اینستاگرام",
  "kernel_setting.legal_address.search_words": "آدرس, نشانی فروشگاه, آدرس فروشگاه",
  "kernel_setting.legal_name.search_words": "نام شرکت, اسم شرکت",
  "kernel_setting.registration_number.search_words": "شماره ثبت, شناسه ملی",
  "kernel_setting.vat_number.search_words": "کد اقتصادی, شماره مالیاتی",
  "kernel_setting.copyright_text.search_words": "کپی‌رایت, پایین سایت, فوتر",
  "kernel_setting.instance_calendar.search_words": "شمسی, میلادی, تاریخ, جلالی",
  "kernel_setting.reports_timezone.search_words": "ساعت, منطقه زمانی, تایم‌زون",
  "kernel_setting.default_locale.search_words": "زبان سایت, زبان اصلی",
  "kernel_setting.auth_registration_open.search_words": "ثبت‌نام, عضویت",
  "kernel_setting.auth_google_enabled.search_words": "گوگل, ورود",
  "kernel_setting.ops_notification_emails.search_words": "هشدارها, ایمیل هشدار",
  "kernel_setting.security_captcha_provider.search_words": "کپچا, ربات, من ربات نیستم",
};
