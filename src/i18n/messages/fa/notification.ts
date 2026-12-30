/** Persian catalog — notifications (M27 T27.9 batch D). */
export const faNotification: Readonly<Record<string, string>> = {
  "notification.channel_rebind_needs_secret":
    "تغییر {fields} این کانال را به مقصد دیگری می‌برد؛ بنابراین {secrets} ذخیره‌شده باید همراه همین تغییر دوباره وارد شود.",
  "notification.notification_channel_not_found": "کانال اعلان پیدا نشد.",
  "notification.a_notification_channel_with_this_name": "کانال اعلانی با این نام از قبل وجود دارد.",
  "notification.provider_failed_auth":
    "ارائه‌دهنده اعتبارنامهٔ ما را نپذیرفت. نام کاربری و کلید این کانال را بررسی کنید و دوباره راستی‌آزمایی کنید.",
  "notification.provider_failed_connection":
    "اصلاً نتوانستیم به ارائه‌دهنده برسیم. میزبان، درگاه و اینکه چیزی جلوی اتصال را نگرفته باشد بررسی کنید.",
  "notification.provider_failed_timeout":
    "ارائه‌دهنده به‌موقع پاسخ نداد. شاید شلوغ یا در دسترس نباشد؛ دوباره تلاش کنید و اگر ادامه یافت وضعیتش را بررسی کنید.",
  "notification.provider_failed_refused":
    "ارائه‌دهنده پاسخ داد و پیام را نپذیرفت. گیرنده یا محتوا از آن‌هایی نیست که حمل می‌کند.",
  "notification.provider_failed_unknown":
    "ارائه‌دهنده به دلیلی که نمی‌شناسیم ناموفق بود. شناسهٔ زیر را به کسی که می‌تواند گزارش‌ها را بخواند بدهید.",
  "notification.test_no_channel_route":
    "این رویداد هیچ مسیر کانالی ندارد، پس جایی برای ارسال آزمایشی نیست.",
  "notification.test_route_disabled": "مسیر این رویداد خاموش است، پس چیزی ارسال نمی‌شود.",
  "notification.test_channel_inactive": "هیچ کانال فعالی برای نوع این مسیر پیکربندی نشده است.",
  "notification.test_no_template":
    "برای این رویداد روی این کانال قالبی نوشته نشده است، پس چیزی برای رندر وجود ندارد.",
  "notification.test_no_chat_identity":
    "این کانال به حساب افراد در پیام‌رسان خودش پیام می‌فرستد و حساب شما به آن وصل نیست؛ پس جایی برای فرستادن پیام آزمایشی به شما نیست. وصل کردن حساب در پنل انجام نمی‌شود: ربات یا برنامه‌ای که برای آن پیام‌رسان به این سامانه افزوده شده این کار را می‌کند.",
  "notification.buttons_not_supported_for_kind":
    "پیام {kind} دکمه ندارد. دکمه مخصوص پیام گفتگو است.",
  "notification.kind_word.email": "ایمیل",
  "notification.kind_word.inbox": "درون‌برنامه‌ای",
  "notification.kind_word.sms": "پیامک",
  "notification.kind_word.push": "اعلان فوری",
  "notification.kind_word.chat": "گفتگو",
  "notification.buttons_invalid": "دکمه‌ها پذیرفته نشد: {reason}.",
  "notification.test_render_refused":
    "این کانال نمی‌تواند پیام آزمایشی پیش‌فرض را بفرستد. دروازه‌ای که الگوی تأییدشده می‌خواهد، به یک الگوی آزمایشی روی کانال نیاز دارد.",
  "notification.test_no_provider": "برای نوع این کانال هیچ ارائه‌دهنده‌ای ثبت نشده است.",
  "notification.test_kind_feature_off":
    "چیزی ارسال نشد: این نوع کانال در این سامانه خاموش است. مدیر می‌تواند آن را از بخش قابلیت‌ها روشن کند.",
  "notification.test_event_feature_off":
    "چیزی ارسال نشد: قابلیتی که این رویداد به آن تعلق دارد خاموش است و این رویداد اصلاً ارسال نمی‌شود.",
  "notification.test_kill_switch":
    "چیزی ارسال نشد: کانال‌های هزینه‌دار خاموش هستند (کلید قطع اضطراری).",
  "notification.channel_last_reachable_delete":
    "این تنها کانالی است که {count} رویدادِ فعال هنوز می‌تواند به آن برسد، پس حذفش آن‌ها را بی‌صدا از کار می‌اندازد: {events}. کانال دیگری از همین نوع بسازید یا نخست آن رویدادها را خاموش کنید.",
  "notification.channel_last_reachable_deactivate":
    "این تنها کانالی است که {count} رویدادِ فعال هنوز می‌تواند به آن برسد، پس خاموش‌کردنش آن‌ها را بی‌صدا از کار می‌اندازد: {events}. کانال دیگری از همین نوع بسازید یا نخست آن رویدادها را خاموش کنید.",
  "notification.the_acting_admin_has_no_email": "مدیر کنشگر ایمیلی برای ارسال آزمایشی ندارد.",
  "notification.test_send_email_unverified":
    "پیش از ارسال آزمایشی، نشانی ایمیل خودتان را تأیید کنید.",
  "notification.test_send_phone_unverified":
    "پیش از ارسال پیامک آزمایشی، شمارهٔ تلفن خودتان را تأیید کنید.",
  "notification.test_send_no_push_device":
    "پیش از ارسال آزمایشی، این مرورگر را برای اعلان‌های فوری ثبت کنید.",
  "notification.smtp_channel_config_must_be_an": "پیکربندی کانال SMTP باید یک شیء باشد.",
  "notification.notification_event_not_found": "رویداد اعلان پیدا نشد.",
  "notification.reminder_not_found": "یادآور پیدا نشد.",
  "notification.reminder_offsets_repeat": "هر فاصله‌ی زمانی فقط یک بار پذیرفته می‌شود.",
  "notification.reminder_offsets_not_used":
    "این یادآور زمان‌بندی خودش را دارد و فاصله‌ی زمانی نمی‌پذیرد.",
  "notification.reminder_needs_an_offset": "یادآورِ روشن دست‌کم یک فاصله‌ی زمانی لازم دارد.",
  "notification.no_template_exists_for_this_event":
    "هیچ قالبی برای این رویداد، کانال و مخاطب وجود ندارد.",
  "notification.the_chosen_channel_does_not_exist":
    "کانال انتخاب‌شده وجود ندارد یا نوع نادرستی دارد.",
  "notification.smtp_config_incomplete":
    "کانال ایمیل کامل نیست: میزبان SMTP، درگاه SMTP و نشانی فرستنده لازم است.",
  "notification.smtp_user_empty":
    "نام کاربری کانال SMTP خالی است. SMTP_USER (یا `user` کانال) را تنظیم کنید: رله باید ورود با نام کاربری را بپذیرد.",
  "notification.smtp_password_empty":
    "رمز عبور کانال SMTP خالی است. SMTP_PASS (یا `password` کانال) را تنظیم کنید: رله باید ورود با رمز عبور را بپذیرد.",
  "notification.smtp_starttls_required":
    "رله‌ی SMTP باید روی درگاه خود STARTTLS ارائه دهد، یا از همان آغاز روی درگاه ۴۶۵ با TLS کار کند. رله‌ی بدون آن قابل استفاده نیست.",
  "notification.event_channel_unsupported": 'رویداد "{event}" از کانال {channel} پشتیبانی نمی‌کند.',
  "notification.no_route_for_audience": "هیچ مسیر {audience} برای این رویداد + کانال وجود ندارد.",
  "notification.template_undeclared_vars":
    "قالب به متغیر(های) اعلام‌نشده ارجاع می‌دهد: {undeclared}. مجاز: {allowed}.",
  // --- M41: کانال‌ها به‌عنوان افزونه --------------------------------------
  "notification.channel_kind_unregistered":
    'نوع کانال "{kind}" ناشناخته است. مسیر یا قالب فقط می‌تواند نوعی را نام ببرد که در رجیستری ثبت شده باشد.',
  "notification.channel_type_unregistered":
    'هیچ ارائه‌دهنده‌ای برای کانال نوع "{type}" ثبت نشده است.',
  "notification.channel_kind_feature_off":
    'تا وقتی قابلیت "{feature}" خاموش است نمی‌توان کانال {kind} افزود. مدیر می‌تواند آن را از بخش قابلیت‌ها روشن کند.',
  "notification.channel_config_invalid": "پیکربندی این کانال نامعتبر یا ناقص است: {fields}.",
  "notification.destination_match_invalid":
    'قاعدهٔ مقصد "{rule}" یک پیش‌شمارهٔ تلفن (مثل "+98") یا نشانهٔ فراگیر "*" نیست.',
  "notification.sms_config_incomplete":
    "کانال پیامک کامل نیست: شناسهٔ حساب، توکن احراز هویت و شمارهٔ فرستنده لازم است.",
  "notification.channel_sends_no_patterns": "درگاه این کانال پیام با الگوی تأییدشده نمی‌فرستد.",
  "notification.channel_pattern_not_found": "این الگو روی این کانال ثبت نشده است.",
  "notification.pattern_event_has_no_sms": "این رویداد با پیامک فرستاده نمی‌شود.",
  "notification.pattern_audience_not_of_event": "این رویداد برای این مخاطب فرستاده نمی‌شود.",
  "notification.pattern_locale_not_enabled": "این زبان در این سامانه فعال نیست.",
  "notification.pattern_params_repeated": "نام یکی از پارامترهای الگو بیش از یک بار آمده است.",
  "notification.pattern_unknown_at_gateway": "درگاه الگویی با این کد نمی‌شناسد.",
  "notification.pattern_params_mismatch": "پارامترهای این الگو در درگاه این‌هاست: {expected}.",
  "notification.pattern_not_supported_for_kind":
    "کانال نوع {kind} از قالب‌های الگویی سمت ارائه‌دهنده استفاده نمی‌کند.",
  "notification.pattern_args_undeclared":
    "آرگومان‌های الگو به متغیر(های) اعلام‌نشده ارجاع می‌دهند: {undeclared}. مجاز: {allowed}.",
  "notification.pattern_ref_required":
    "قالب الگویی به شناسهٔ الگوی ارائه‌دهنده برای این زبان نیاز دارد.",
  "notification.route_step_already_present": "این کانال هم‌اکنون یکی از گام‌های این مسیر است.",
  "notification.route_step_not_found": "چنین گامی در مسیر این رویداد وجود ندارد.",
  "notification.route_primary_not_removable":
    "گام اصلی حذف‌شدنی نیست — آن را غیرفعال کنید یا گام دیگری را اصلی کنید.",
  "notification.route_order_must_list_every_step":
    "بازچینش باید همهٔ گام‌های مسیر را دقیقاً یک‌بار فهرست کند.",
  "notification.push_subscription_invalid":
    "اشتراک اعلان فوری به یک نشانی و هر دو کلید مرورگر نیاز دارد.",
  "notification.push_subscription_not_found": "اشتراک اعلان فوری پیدا نشد.",
  // برچسب فیلدهای پیکربندی کانال — فرم مدیریت از شمای اعلام‌شدهٔ افزونه ساخته می‌شود.
  "notification.provider.email_smtp": "ایمیل (SMTP)",
  "notification.provider.sms_twilio": "پیامک (Twilio)",
  "notification.provider.sms_ippanel": "پیامک (آی‌پی‌پنل)",
  "notification.provider.web_push": "اعلان فوری (مرورگر)",
  "notification.provider.push_fcm": "اعلان برنامهٔ گوشی (Firebase)",
  "notification.provider.inbox": "صندوق پیام درون سایت",
  "notification.config.smtp_host": "میزبان SMTP",
  "notification.config.smtp_port": "درگاه SMTP",
  "notification.config.smtp_user": "نام کاربری SMTP",
  "notification.config.smtp_password": "رمز عبور SMTP",
  "notification.config.smtp_from_email": "نشانی فرستنده",
  "notification.config.smtp_from_name": "نام فرستنده",
  "notification.config.smtp_reply_to": "نشانی پاسخ",
  "notification.config.twilio_account_sid": "شناسهٔ حساب Twilio",
  "notification.config.twilio_auth_token": "توکن احراز هویت Twilio",
  "notification.config.twilio_from_number": "شمارهٔ فرستنده (E.164)",
  "notification.config.ippanel_api_key": "کلید API آی‌پی‌پنل",
  "notification.config.ippanel_from_number": "خط فرستنده (با کد کشور)",
  "notification.config.sms_price_per_message_minor": "بهای هر بخش (واحد خرد)",
  "notification.config.sms_currency": "واحد پول صورت‌حساب",
  "notification.push_config_incomplete":
    "کانال اعلان فوری کامل نیست: نشانی تماس، کلید عمومی و کلید خصوصی VAPID لازم است.",
  "notification.config.fcm_project_id": "شناسهٔ پروژهٔ Firebase",
  "notification.config.fcm_client_email": "ایمیل حساب سرویس",
  "notification.config.fcm_private_key": "کلید خصوصی حساب سرویس (PEM از فایل کلید JSON)",
  "notification.config.vapid_subject": "نشانی تماس VAPID (mailto: یا https:)",
  "notification.config.vapid_public_key": "کلید عمومی VAPID",
  "notification.config.vapid_private_key": "کلید خصوصی VAPID",
  "notification.config.pattern.fcm_project_id":
    "حروف کوچک، رقم و خط تیره، ۶ تا ۳۰ نویسه، با یک حرف شروع شود (project_id فایل کلید).",
  "notification.config.pattern.fcm_client_email":
    "نشانی حساب سرویس که به .iam.gserviceaccount.com ختم می‌شود.",
  "notification.config.pattern.vapid_subject": "باید با mailto: یا https:// شروع شود.",
  "notification.config.pattern.ippanel_from_number":
    "علامت مثبت، کد کشور و سپس حروف یا ارقام، همان‌طور که درگاه خط را فهرست می‌کند.",
  "notification.config.pattern.currency_code": "یک کد ارز سه‌حرفی با حروف بزرگ، مانند EUR.",
  "notification.config.pattern.twilio_account_sid": "AC و سپس ۳۲ نویسهٔ هگزادسیمال.",
  "notification.config.pattern.e164_number":
    "یک شماره با قالب E.164: علامت مثبت، کد کشور و شماره، در مجموع ۷ تا ۱۵ رقم.",
  "notification.inbox_group_invalid":
    "فیلتر گروه صندوق پیام یک پیشوند کلید رویداد مانند «order» یا «case» است.",
  "notification.inbox_item_not_found": "اعلان پیدا نشد.",
  "notification.push_subscription_not_yours":
    "این مرورگر به حساب دیگری ثبت شده است. ابتدا آن را از همان‌جا حذف کنید.",
  // The digest wrapper's subject (M51 T51.5b, #346 AC6). Two keys chosen by
  // count rather than one string with a number in it: "1 updates" is the
  // reader-facing failure, and English and Farsi do not agree about when a
  // plural starts. `subject_one` is unreachable while a window of one delivers
  // the ordinary message it accumulated — kept so that if that rule is ever
  // broken the reader still gets correct grammar.
  // گزارش ارسال (#1470 D2).
  "notification.delivery_not_found": "چنین ارسالی وجود ندارد.",
  "notification.delivery_instance_only":
    "گزارش ارسال از آنِ کل سامانه است. برای خواندن آن به سازمان اصلی سامانه بروید.",
  "notification.digest.subject_many": "{count} به‌روزرسانی از {siteName}",
  "notification.event_mandatory_cannot_switch_off":
    "این رویداد اجباری است: خاموش‌کردنش پیامی را که مردم باید دریافت کنند ساکت می‌کند ({event}).",
  "notification.event_last_route_cannot_switch_off":
    "این آخرین مسیر فعال رویداد {event} است و خاموش‌کردن آن یعنی رویداد روشن می‌ماند و به کسی نمی‌رسد. نخست مسیر دیگری را فعال کنید یا خود رویداد را خاموش کنید.",
  "notification.event_without_route_cannot_switch_on":
    "رویداد {event} هیچ مسیر فعالی ندارد و روشن‌کردن آن یعنی روشن می‌ماند و به کسی نمی‌رسد. نخست یک مسیر را فعال کنید.",
  "notification.route_changed_concurrently":
    "مسیر هم‌زمان توسط کس دیگری تغییر کرد. دوباره بارگیری کنید و دوباره تلاش کنید.",
  "notification.route_order_duplicate_step": "یک گام بیش از یک‌بار در ترتیب جدید آمده است.",
  "notification.test_event_disabled": "این رویداد خاموش است، پس چیزی ارسال نمی‌شود.",
  "notification.test_template_refused": "قالب برای این کانال پذیرفته نمی‌شود: {reason}",
  "notification.pattern_last_of_pattern_event":
    "این رویداد به‌صورت الگو فرستاده می‌شود و این آخرین الگوی آن است: حذفش پیام را متوقف می‌کند.",
  "notification.template_audience_not_of_event":
    "رویداد {event} برای مخاطب {audience} فرستاده نمی‌شود، پس متنی برای آن هرگز خوانده نمی‌شود.",
  "notification.template_needs_unsubscribe":
    "این پیام به رضایت نیاز دارد، پس متن آن باید راه انصراف را داشته باشد: متغیر {variable} را میان دو آکولاد در متن بگذارید.",
  // The opening line of a message to a person, and the word a template written
  // with `firstName` gets for an account that holds no name (#214).
  "notification.greeting.named": "{name} عزیز،",
  "notification.greeting.unnamed": "سلام،",
  "notification.greeting.someone": "کاربر",
  "notification.value.courier": "پیک",
  "notification.value.not_given": "ثبت نشده",
  "notification.value.refunded_in_full": "مبلغ پرداختی شما کامل بازگردانده شد.",
  "notification.value.guest": "یک مهمان",
  "notification.value.your_order": "سفارش شما",
  "notification.value.your_top_up": "شارژ کیف پول شما",
  "notification.value.a_payment": "یک پرداخت",
  "notification.value.discount": "تخفیف",
  "notification.value.price_override": "تغییر دستی قیمت",
};
