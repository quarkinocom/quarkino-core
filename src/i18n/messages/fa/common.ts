/** Persian catalog — cross-cutting / handler-generated messages (M27). */
export const faCommon: Readonly<Record<string, string>> = {
  INTERNAL_SERVER_ERROR: "خطایی رخ داد.",
  SERVICE_UNAVAILABLE: "این سرویس در حال حاضر در دسترس نیست.",
  "database.took_too_long": "این کار بیش از حد طول کشید و متوقف شد. لطفاً کمی بعد دوباره تلاش کنید.",
  BAD_GATEWAY:
    "سرویسی که این درخواست به آن وابسته است با خطا روبه‌رو شد. کمی بعد دوباره تلاش کنید.",
  REQUEST_VALIDATION: "درخواست نامعتبر است. لطفاً فیلدهای مشخص‌شده را بررسی کنید.",

  // مرتب‌سازی و فیلتر فهرست‌ها (#544)
  "list.invalid_sort": "مرتب‌سازی بر اساس «{sort}» ممکن نیست. مقادیر مجاز: {allowed}.",
  "list.page_too_far": "این صفحه در فهرست بیش از حد جلو است. با یک فیلتر فهرست را محدود کنید.",
  "list.invalid_date": "«{param}» باید یک تاریخ یا تاریخ‌وزمان ISO 8601 باشد.",
  // Paging by cursor (M80 T80.7). One sentence for every way a cursor can be
  // wrong, because the remedy is the same in each.
  "pagination.invalid_cursor": "نشانگر صفحه معتبر نیست. از صفحهٔ اول دوباره شروع کنید.",

  // The generic refusal a rate limit and an address block share (#685). It is
  // in the catalogue so that the language a blocked visitor asked in is a
  // language this instance can actually answer in — the plumbing was corrected
  // first, and without a translated string that correction changes nothing a
  // reader would notice.
  RATE_LIMITED: "درخواست‌های بیش از حد.",

  // رد درخواست‌هایی که پیش از رسیدن به هندلر رخ می‌دهند (#924، #1038)
  UNSUPPORTED_MEDIA_TYPE: "این نقطهٔ پایانی این نوع محتوا را نمی‌پذیرد.",
  PAYLOAD_TOO_LARGE: "این درخواست از چیزی که این نقطهٔ پایانی می‌پذیرد بزرگ‌تر است.",
  URI_TOO_LONG: "این نشانی از چیزی که این سرور می‌پذیرد بلندتر است.",
  "list.id_set_empty": "«{param}» بدون هیچ شناسه‌ای فرستاده شده است.",
  "list.id_set_too_large":
    "«{param}» شامل {given} شناسه است؛ حداکثر {max} شناسه پذیرفته می‌شود. آن‌ها را به‌صورت صفحه‌بندی‌شده درخواست کنید.",
  "list.invalid_actor_id": "«{param}» باید یک حساب کاربری را مشخص کند.",

  // فیلتر تاریخ با تقویم مشخص (T62.3، #405)
  "list.date_calendar_unsupported":
    "این فهرست {param} را نمی‌پذیرد؛ تاریخ‌های آن فقط ISO 8601 هستند.",
  "list.date_calendar_unknown": "تقویم «{calendar}» ناشناخته است. مقادیر مجاز: {allowed}.",
  "list.date_calendar_datetime":
    "وقتی تقویم مشخص شده باشد، «{param}» باید فقط تاریخ (YYYY-MM-DD) باشد؛ ساعتِ روز خودش وابسته به منطقهٔ زمانی است.",
  "list.civil_date_invalid": "«{param}» در تقویم {calendar} وجود ندارد.",
  "client.upgrade_required":
    "این نسخه از برنامه دیگر پشتیبانی نمی‌شود. لطفاً به نسخه‌ی {minimumVersion} یا جدیدتر به‌روزرسانی کنید.",
  "realtime.unknown_kind": "نوع جریانِ «{kind}» اینجا تعریف نشده است.",
  "realtime.unknown_event": "نوع جریانِ «{kind}» رویدادی به نام «{event}» ندارد.",
  "realtime.invalid_event":
    "دادهٔ «{event}» با آنچه نوع جریانِ «{kind}» توصیف می‌کند نمی‌خواند: {problems}.",
  "realtime.invalid_topic": "این نام یک جریان نیست.",
  "realtime.topic_closed": "این جریان پایان یافته است.",
  "realtime.live_kind_not_readable":
    "نوع جریانِ «{kind}» زنده است: چیزی از آن نگه داشته نمی‌شود تا دوباره خوانده، تکه‌تکه نوشته یا متوقف شود.",
  "realtime.event_too_large": "هر رویدادِ یک جریان حداکثر {maxBytes} بایت است.",
  "realtime.unavailable": "به‌روزرسانی زنده در حال حاضر در دسترس نیست.",
  "realtime.no_topic_allowed": "هیچ‌یک از این جریان‌ها با این نشست قابل خواندن نیست.",
  "limits.busy": "این کار هم‌اکنون در حال انجام است. پس از پایان آن دوباره تلاش کنید.",
  "limits.unavailable": "این کار در حال حاضر قابل شروع نیست. لطفاً کمی بعد دوباره تلاش کنید.",
  "identity.unknown_provider": "ارائه‌دهندهٔ هویت «{provider}» در اینجا تعریف نشده است.",
  "identity.invalid_reference": "این هویتی نیست که یک ارائه‌دهنده داده باشد.",
  "identity.account_creation_closed": "در اینجا از طریق این ارائه‌دهنده حسابی ساخته نمی‌شود.",
  "identity.account_disabled": "این حساب قابل استفاده نیست.",
  "identity.handoff_role_holder":
    "حسابی که نقش دارد با پیوند وارد وب نمی‌شود. از صفحهٔ ورود پنل وارد شوید.",
  "identity.already_linked": "این هویت، یا هویت دیگری از همین ارائه‌دهنده، از قبل متصل است.",
  "identity.last_identifier":
    "این تنها راه دسترسی به حساب است. ابتدا یک نشانی ایمیل یا شمارهٔ تلفن اضافه کنید.",
  "identity.not_linked": "هیچ هویتی از این ارائه‌دهنده به این حساب متصل نیست.",
  "identity.google": "گوگل",
  "realtime.too_many_topics": "هر اتصال حداکثر {max} جریان را حمل می‌کند.",
  "realtime.too_many_connections":
    "هم‌اکنون {max} اتصال زنده باز دارید. یکی را ببندید یا کمی بعد دوباره تلاش کنید.",
  "realtime.invalid_cursor": "این نشانگر اینجا صادر نشده است. بدون آن دوباره وصل شوید.",
  "realtime.ticket_invalid": "این بلیت معتبر نیست. یک بلیت تازه بگیرید و دوباره وصل شوید.",
  "realtime.websocket_expected": "این نشانی با WebSocket کار می‌کند. با درخواست ارتقا وصل شوید.",
  "client.key_invalid": "این کلید سرویس معتبر نیست.",
  "client.disabled": "این کلاینت سرویس غیرفعال است.",
  "client.scope_required": "دسترسی «{scope}» به این کلید سرویس داده نشده است.",
  "client.address_not_allowed": "این کلید سرویس از این نشانی قابل استفاده نیست.",
  "service_client.not_found": "چنین کلاینت سرویسی وجود ندارد.",
  "service_client.key_not_found": "چنین کلیدی وجود ندارد.",
  "service_client.key_taken": "کلاینت سرویس دیگری همین کلید را دارد.",
  "service_client.scope_unknown": "دسترسی «{scope}» اینجا تعریف نشده است.",
  "service_client.address_invalid": "«{value}» یک بازهٔ نشانی (CIDR) نیست.",
  "service_client.key_limit":
    "هر کلاینت سرویس حداکثر {max} کلید فعال دارد. پیش از صدور کلید تازه یکی را باطل کنید.",
  "service_client.expiry_in_past": "زمان انقضای کلید باید در آینده باشد.",
  "common.temporarily_unavailable":
    "سرویسی که به آن وابسته‌ایم اکنون پاسخ نمی‌دهد. لطفاً کمی بعد دوباره تلاش کنید.",
  "system.queues_unavailable": "صف‌ها اکنون پاسخ نمی‌دهند. کمی بعد دوباره تلاش کنید.",
  "system.queue_not_found": "صفی با این نام وجود ندارد.",
  "system.job_not_found": "این صف چنین کاری ندارد.",
  "system.job_not_failed": "فقط کار ناموفق را می‌توان دوباره به صف برگرداند.",
  "webhook.not_found": "چنین اشتراک وب‌هوکی وجود ندارد.",
  "webhook.subscriptions_are_the_instances":
    "اشتراک‌های وب‌هوک متعلق به کل سامانه‌اند و تنها اپراتوری که از طرف کل سامانه عمل می‌کند آن‌ها را مدیریت می‌کند.",
  "webhook.url_invalid": "این نشانی برای ارسال وب‌هوک معتبر نیست.",
  "webhook.url_not_https": "وب‌هوک فقط از راه https فرستاده می‌شود.",
  "webhook.url_private": "وب‌هوک به میزبان خصوصی، خودِ همین دستگاه یا شبکهٔ محلی فرستاده نمی‌شود.",
  "webhook.event_unknown": "رویداد دامنه‌ای با کلید «{event}» در این سامانه تعریف نشده است.",
  "webhook.delivery_not_found": "این اشتراک چنین ارسالی ندارد.",
  "webhook.delivery_pending":
    "این ارسال هنوز در نوبت تلاش است؛ وقتی تحویل شد یا شکست خورد، می‌توان دوباره فرستادش.",
  "webhook.subscription_disabled": "این اشتراک خاموش است. پیش از ارسال، آن را روشن کنید.",
  "webhook.secret_rotated_meanwhile":
    "در همین فاصله کس دیگری رمز را عوض کرد. اشتراک را دوباره بخوانید و اگر هنوز لازم است، دوباره عوض کنید.",
  "broadcast.instance_only":
    "پیام همگانی به مخاطبان همهٔ سازمان‌ها فرستاده می‌شود. برای کار با آن در سازمان اصلی سامانه فعالیت کنید.",
  "broadcast.audience.all_users.label": "همهٔ مشتریان",
  "broadcast.audience.all_users.description":
    "همهٔ حساب‌های فعالی که نقشی ندارند: مشتریان، نه اپراتورها. این‌که به هر کس از این کانال می‌توان پیام داد و به پیام تبلیغاتی رضایت داده است یا نه، هنگام ارسال و برای هر نفر جدا بررسی می‌شود.",
  "broadcast.audience.with_identity.label": "حساب‌های شناخته‌شده نزد یک ارائه‌دهندهٔ هویت",
  "broadcast.audience.with_identity.description":
    "همهٔ حساب‌های فعالی که نقشی ندارند و نزد یک ارائه‌دهنده هویتی بیرونی دارند: کسانی که بازوی یک پیام‌رسان آن‌ها را دیده یا ورودِ یک شریک آورده است. ارائه‌دهنده را انتخاب کنید.",
  "broadcast.not_found": "چنین پیام همگانی‌ای وجود ندارد.",
  "broadcast.not_a_draft": "این پیام همگانی ارسال شده و دیگر قابل تغییر نیست.",
  "broadcast.not_cancellable": "پیام همگانی‌ای که وضعیتش «{status}» است قابل لغو نیست.",
  "broadcast.status_word.DRAFT": "پیش‌نویس",
  "broadcast.status_word.QUEUED": "در صف ارسال",
  "broadcast.status_word.SENDING": "در حال ارسال",
  "broadcast.status_word.SENT": "ارسال‌شده",
  "broadcast.status_word.CANCELLED": "لغوشده",
  "broadcast.status_word.FAILED": "ناموفق",
  "broadcast.part.subject": "عنوان",
  "broadcast.part.buttons": "دکمه",
  "broadcast.part.assetId": "تصویر یا فایل",
  "broadcast.channel_unusable":
    "این کانال وجود ندارد، خاموش است، یا ارائه‌دهندهٔ آن اینجا در دسترس نیست.",
  "broadcast.audience_unknown": "مخاطبی با نام «{audience}» اینجا تعریف نشده است.",
  "broadcast.audience_params_invalid": "مخاطب «{audience}» این پارامترها را نمی‌پذیرد: {reason}.",
  "broadcast.audience_reason.takes_none": "این مخاطب پارامتری نمی‌گیرد",
  "broadcast.audience_reason.parameter_unknown": "«{name}» جزو آن‌ها نیست",
  "broadcast.audience_reason.provider_required": "ارائه‌دهندهٔ هویت انتخاب نشده است",
  "broadcast.audience_reason.provider_unknown": "چنین ارائه‌دهندهٔ هویتی در این سامانه نیست",
  "broadcast.class_invalid": "پیام همگانی یا خدماتی است یا تبلیغاتی.",
  "broadcast.schedule_invalid": "این مقدار تاریخ و زمان نیست.",
  "broadcast.default_locale_missing": "متن باید به زبان پیش‌فرض («{locale}») نوشته شده باشد.",
  "broadcast.locale_not_enabled": "زبان «{locale}» اینجا فعال نیست.",
  "broadcast.text_required": "محتوای زبان «{locale}» متن ندارد.",
  "broadcast.subject_required": "پیام {kind} عنوان می‌خواهد و «{locale}» عنوان ندارد.",
  "broadcast.content_not_for_kind": "این بخش جا نمی‌گیرد: پیام {kind} {field} ندارد.",
  "broadcast.buttons_invalid": "دکمه‌ها قابل ارسال نیستند: {reason}.",
  "broadcast.asset_unknown": "چنین فایلی وجود ندارد.",
  "broadcast.class_switched_off":
    "پیام‌های همگانی این دسته خاموش‌اند: رویداد اعلان «{event}» غیرفعال است.",
  "broadcast.kind_feature_off": "این نوع کانال در این سامانه خاموش است.",
  "broadcast.kill_switch": "کانال‌های هزینه‌دار خاموش‌اند (کلید قطع).",
  "broadcast.queue_unavailable":
    "این پخش به صف نرفت، پس ارسال نشد و هنوز پیش‌نویس است. کمی بعد دوباره تلاش کنید.",
  "idempotency.key_required": "این درخواست به سرآیند Idempotency-Key نیاز دارد.",
  "idempotency.key_invalid": "سرآیند Idempotency-Key باید بین ۱۶ تا ۱۲۸ نویسه باشد.",
  "idempotency.key_reused":
    "این Idempotency-Key پیش‌تر برای درخواست دیگری به کار رفته است. کلید تازه‌ای بفرستید.",
  "idempotency.in_progress":
    "درخواست نخست با این Idempotency-Key هنوز در حال پردازش است. کمی بعد دوباره تلاش کنید.",
  "common.changed_since_read":
    "پس از آنکه این را باز کردید، شخص دیگری آن را ذخیره کرده است. دوباره بارگذاری کنید و تغییرتان را از نو بدهید.",
  "documents.not_found": "سند پیدا نشد.",
  "documents.version_not_found": "این نسخه از سند وجود ندارد.",
  "documents.key_taken": "سندی با این کلید از قبل وجود دارد.",
  "documents.version_conflict": "هم‌زمان نسخهٔ دیگری افزوده شد. دوباره تلاش کنید.",
  "documents.draft_changed":
    "این پیش‌نویس هنگام انتشار ویرایش شد. دوباره آن را بخوانید و بعد منتشر کنید.",
  "documents.version_never_in_force":
    "نسخهٔ {version} پس از تاریخ این نسخه به اجرا درآمده است، پس این یکی هرگز به اجرا درنمی‌آید. تاریخ دیرتری انتخاب کنید، یا تاریخ را خالی بگذارید تا همین حالا به اجرا درآید.",
  "documents.version_published": "نسخهٔ منتشرشده قابل تغییر نیست. به‌جای آن نسخهٔ تازه‌ای بیفزایید.",
  "documents.version_not_current": "این نسخهٔ جاری سند نیست. نسخهٔ جاری {version} است.",
  "documents.acceptance_required": "ابتدا باید نسخهٔ جاری یک سند را بپذیرید.",
  "documents.acceptance_required_at_registration":
    "برای ساختن حساب، نسخهٔ جاری هر سندی را که این سایت می‌خواهد بپذیرید.",
  "documents.acceptance_is_personal": "پذیرش سند فقط توسط خود شخص ممکن است، نه در نشست پشتیبانی.",
  "documents.invalid_version": "متن نسخه معتبر نیست.",
  "documents.body_required": "هر نسخه دست‌کم به متن در یک زبان نیاز دارد.",
  "documents.body_too_long": "متن بیش از حد طولانی است.",
  "documents.locale_invalid": "این یک کد زبان نیست.",
  "broadcast.service_needs_confirmation":
    "پیام خدماتی چیزی نمی‌فروشد و رضایت نمی‌خواهد. تأیید کنید که این پیام چیزی نمی‌فروشد، یا «بازاریابی» را انتخاب کنید.",
};
