/** Persian catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const faKernelEventLabels: Readonly<Record<string, string>> = {
  "kernel_event.account.absorbed_another.label": "حساب دیگری در حساب شما ادغام شد",
  "kernel_event.account.absorbed_another.description":
    "وقتی حساب دیگری در این حساب ادغام می‌شود؛ به دست اپراتور یا چون هر دو یک شمارهٔ تأییدشده دارند. به صاحب حسابی که می‌ماند فرستاده می‌شود.",
  "kernel_event.account.data_export_ready.label": "خروجی داده‌های شما آماده است",
  "kernel_event.account.data_export_ready.description":
    "وقتی نسخهٔ داده‌های شخصی که کسی خواسته آمادهٔ دریافت است. به همان شخص فرستاده می‌شود.",
  "kernel_event.account.email_change_confirm.label": "تأیید نشانی ایمیل تازه",
  "kernel_event.account.email_change_confirm.description":
    "وقتی کسی می‌خواهد ایمیل حسابش را عوض کند. به نشانی تازه فرستاده می‌شود، با پیوندی که تغییر را کامل می‌کند.",
  "kernel_event.account.email_change_requested.label": "درخواست تغییر ایمیل ثبت شد",
  "kernel_event.account.email_change_requested.description":
    "وقتی تغییر ایمیل یک حساب درخواست می‌شود. به نشانی کنونی حساب فرستاده می‌شود تا صاحبش از تغییری که نخواسته باخبر شود.",
  "kernel_event.account.email_changed_by_support.label": "نشانی ورود شما را پشتیبانی تغییر داد",
  "kernel_event.account.email_changed_by_support.description":
    "وقتی اپراتور ایمیل یک حساب را عوض می‌کند. به نشانی پیشین فرستاده می‌شود.",
  "kernel_event.account.email_verify.label": "تأیید ایمیل",
  "kernel_event.account.email_verify.description":
    "وقتی یک نشانی ایمیل باید تأیید شود، برای نمونه پس از ثبت‌نام. به همان نشانی فرستاده می‌شود، با پیوند تأیید.",
  "kernel_event.account.password_changed.label": "رمز عبور شما تغییر کرد",
  "kernel_event.account.password_changed.description":
    "وقتی رمز عبور یک حساب عوض می‌شود و نشست‌های دیگرش پایان می‌یابند. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.account.password_removed.label": "رمز عبور شما برداشته شد",
  "kernel_event.account.password_removed.description":
    "وقتی رمز عبور یک حساب از درون خود حساب برداشته می‌شود و ورود از آن پس تنها با کد یک‌بارمصرف است. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.account.phone_change_confirm.label": "تأیید شمارهٔ تلفن",
  "kernel_event.account.phone_change_confirm.description":
    "وقتی کسی یک شمارهٔ موبایل را تأیید می‌کند: شمارهٔ تازهٔ حسابش، یا شمارهٔ کنونی که هنوز تأیید نشده است. با پیامک به همان شماره فرستاده می‌شود، با کدی که کار را تمام می‌کند.",
  "kernel_event.account.phone_change_requested.label": "درخواست تغییر تلفن ثبت شد",
  "kernel_event.account.phone_change_requested.description":
    "وقتی تغییر شمارهٔ موبایل یک حساب درخواست می‌شود. به ایمیل حساب فرستاده می‌شود تا صاحبش از تغییری که نخواسته باخبر شود.",
  "kernel_event.account.phone_changed_by_support.label": "شمارهٔ تلفن شما را پشتیبانی تغییر داد",
  "kernel_event.account.phone_changed_by_support.description":
    "وقتی اپراتور شمارهٔ موبایل یک حساب را برمی‌دارد. به ایمیل حساب فرستاده می‌شود.",
  "kernel_event.account.phone_put_in_force_by_support.label":
    "پشتیبانی شمارهٔ تلفن تازه‌ای روی حساب شما ثبت کرد",
  "kernel_event.account.phone_put_in_force_by_support.description":
    "وقتی اپراتور برای کسی که شماره‌اش را از دست داده، شمارهٔ تازه را بی‌درنگ روی حساب می‌گذارد و نشست‌هایش را پایان می‌دهد. به ایمیل حساب و با پیامک به شمارهٔ پیشین فرستاده می‌شود.",
  "kernel_event.account.phone_change_started_by_support.label":
    "پشتیبانی درخواست تغییر شمارهٔ تلفن شما را داد",
  "kernel_event.account.phone_change_started_by_support.description":
    "وقتی اپراتور تغییر شمارهٔ موبایل یک حساب را آغاز می‌کند و شمارهٔ تازه هنوز تأیید نشده است. به ایمیل حساب و با پیامک به شمارهٔ کنونی فرستاده می‌شود.",
  "kernel_event.account.second_factor_removed_by_support.label":
    "مرحلهٔ دوم ورود شما را پشتیبانی برداشت",
  "kernel_event.account.second_factor_removed_by_support.description":
    "وقتی اپراتور مرحلهٔ دوم ورود یک حساب را برمی‌دارد، بیشتر چون صاحبش آن را از دست داده است. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.account.session_revoked.label": "پشتیبانی یک نشست را پایان داد",
  "kernel_event.account.session_revoked.description":
    "وقتی اپراتور یک یا همهٔ نشست‌های یک حساب را پایان می‌دهد. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.account.support_access.label": "پشتیبانی وارد حساب شما شد",
  "kernel_event.account.support_access.description":
    "وقتی اپراتور برای کمک به مشتری با حساب او وارد می‌شود. به همان مشتری فرستاده می‌شود.",
  "kernel_event.account.welcome.label": "خوش‌آمدگویی",
  "kernel_event.account.welcome.description":
    "وقتی مشتری ثبت‌نام می‌کند. به همان مشتری فرستاده می‌شود.",
  "kernel_event.admin.bulk_action.label": "خلاصهٔ عملیات گروهی (عملیات)",
  "kernel_event.admin.bulk_action.description":
    "وقتی اپراتور یک عملیات گروهی را روی رکوردهای زیاد اجرا می‌کند یا بخشی از آن شکست می‌خورد. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.admin.developer_role_changed.label": "سطح توسعه‌دهنده تغییر کرد (امنیت)",
  "kernel_event.admin.developer_role_changed.description":
    "وقتی نقش توسعه‌دهنده به مدیری داده یا از او گرفته می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.admin.feature_toggled.label": "قابلیت روشن یا خاموش شد (عملیات)",
  "kernel_event.admin.feature_toggled.description":
    "وقتی اپراتور قابلیتی را روشن یا خاموش می‌کند. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.admin.login.failed.label": "ورود مدیر (ناموفق)",
  "kernel_event.admin.login.failed.description":
    "وقتی برای حساب یک مدیر رمز عبور اشتباه وارد می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.admin.login.succeeded.label": "ورود مدیر (موفق)",
  "kernel_event.admin.login.succeeded.description":
    "وقتی مدیری وارد پنل می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.admin.secrets_provisioned.label": "رمزهای سامانه ساخته شد (عملیات)",
  "kernel_event.admin.secrets_provisioned.description":
    "وقتی سامانه در نخستین اجرا کلیدهای محرمانهٔ خود را می‌سازد. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.admin.storage_window_alert.label": "استفاده از فضای جایگزین یا آینه (عملیات)",
  "kernel_event.admin.storage_window_alert.description":
    "وقتی فایلی در محل خودش نیست و از فضای جایگزین خوانده می‌شود، یا آینه فایلی را نمی‌پذیرد. برای هر محل دست‌بالا ساعتی یک بار، به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.auth.2fa_disabled.label": "ورود دومرحله‌ای خاموش شد",
  "kernel_event.auth.2fa_disabled.description":
    "وقتی ورود دومرحله‌ای یک حساب خاموش می‌شود. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.auth.2fa_enabled.label": "ورود دومرحله‌ای روشن شد",
  "kernel_event.auth.2fa_enabled.description":
    "وقتی ورود دومرحله‌ای یک حساب روشن می‌شود. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.auth.admin_password_reset.label": "پیوند بازنشانی رمز عبور مدیر",
  "kernel_event.auth.admin_password_reset.description":
    "وقتی مدیری که نمی‌تواند وارد شود رمز عبور تازه می‌خواهد. به همان مدیر فرستاده می‌شود، با پیوند تعیین رمز عبور.",
  "kernel_event.auth.login.locked.label": "قفل موقت حساب (امنیت)",
  "kernel_event.auth.login.locked.description":
    "وقتی حسابی پس از چند ورود ناموفق پیاپی موقتاً قفل می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.auth.new_device.label": "ورود از دستگاه تازه",
  "kernel_event.auth.new_device.description":
    "وقتی از دستگاهی که پیش‌تر دیده نشده وارد حسابی می‌شوند. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.auth.otp_code.label": "کد ورود (یک‌بارمصرف)",
  "kernel_event.auth.otp_code.description":
    "وقتی کسی با کد یک‌بارمصرف ایمیلی وارد می‌شود. به نشانی‌ای که وارد کرده فرستاده می‌شود، با خود کد.",
  "kernel_event.auth.otp_code_sms.label": "کد ورود (یک‌بارمصرف) با پیامک",
  "kernel_event.auth.otp_code_sms.description":
    "وقتی کسی با کد یک‌بارمصرف تلفنی وارد می‌شود. با پیامک به شماره‌ای که وارد کرده فرستاده می‌شود، با خود کد.",
  "kernel_event.auth.passkey_added.label": "کلید عبور افزوده شد",
  "kernel_event.auth.passkey_added.description":
    "وقتی کلید عبوری به حسابی افزوده می‌شود. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.auth.passkey_removed.label": "کلید عبور حذف شد",
  "kernel_event.auth.passkey_removed.description":
    "وقتی کلید عبوری از حسابی حذف می‌شود. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.auth.recovery_code_used.label": "ورود با کد بازیابی",
  "kernel_event.auth.recovery_code_used.description":
    "وقتی با یکی از کدهای بازیابی وارد حسابی می‌شوند. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.auth.suspicious_sign_in.label": "ورودی که به شما شبیه نبود",
  "kernel_event.auth.suspicious_sign_in.description":
    "وقتی ورودی به ورودهای پیشین یک حساب شبیه نیست: نشانی شبکهٔ تازه، مرورگر تازه یا چند تلاش ناموفق پیش از آن. به صاحب حساب فرستاده می‌شود.",
  "kernel_event.automation.provider_down.label": "یک ارائه‌دهندهٔ خودکارسازی از پاسخ بازماند",
  "kernel_event.automation.provider_down.description":
    "وقتی یک ارائه‌دهندهٔ خودکارسازی پی‌درپی شکست می‌خورد و فراخوانی آن متوقف می‌شود. هر بار از کار افتادن یک پیام دارد که به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.automation.rate_anomaly.label": "آهنگ غیرعادی فراخوانی مدل",
  "kernel_event.automation.rate_anomaly.description":
    "وقتی مدل در زمانی کوتاه بیش از حد معمول فراخوانی می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.automation.sisters_stale.label": "ترجمه‌ها کهنه شده‌اند",
  "kernel_event.automation.sisters_stale.description":
    "هر چند وقت یک بار، با فهرست ترجمه‌هایی که متن اصلی‌شان پس از ترجمه عوض شده است. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.automation.spend_threshold.label": "هزینهٔ مدل به آستانه رسید",
  "kernel_event.automation.spend_threshold.description":
    "وقتی هزینهٔ این ماه مدل از آستانهٔ تعیین‌شده در تنظیمات می‌گذرد. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.automation.translation_completed.label": "پیش‌نویس‌های ترجمه آماده است",
  "kernel_event.automation.translation_completed.description":
    "وقتی یک کار ترجمه تمام می‌شود و پیش‌نویس‌هایش آمادهٔ بازبینی است. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.automation.translation_failed.label": "کار ترجمه شکست خورد",
  "kernel_event.automation.translation_failed.description":
    "وقتی یک کار ترجمه با شکست تمام می‌شود. به نشانی‌های عملیات فرستاده می‌شود، با فهرست بخش‌های ناموفق.",
  "kernel_event.broadcasts.failed.label": "پیام همگانی فرستاده نشد",
  "kernel_event.broadcasts.failed.description":
    "وقتی یک پیام همگانی پس از خطاهای پیاپی نمی‌تواند ادامه یابد: آنچه آماده شده فرستاده می‌شود و باقی نه. به اپراتوری که آن را فرستاده خبر داده می‌شود.",
  "kernel_event.broadcasts.finished.label": "پیام همگانی به پایان رسید",
  "kernel_event.broadcasts.finished.description":
    "وقتی تکلیف آخرین پیام یک پیام همگانی روشن می‌شود، با شمار رسیده‌ها، ناموفق‌ها و کنارگذاشته‌ها. به اپراتوری که آن را فرستاده خبر داده می‌شود.",
  "kernel_event.broadcasts.marketing.label": "اطلاعیه (بازاریابی)",
  "kernel_event.broadcasts.marketing.description":
    "وقتی اپراتور یک پیام همگانی بازاریابی می‌فرستد. به کسانی از مخاطبانش می‌رسد که با پیام بازاریابی موافقت کرده‌اند، با پیوندی برای لغو آن.",
  "kernel_event.broadcasts.service.label": "اطلاعیه (خدمت)",
  "kernel_event.broadcasts.service.description":
    "وقتی اپراتور پیامی همگانی دربارهٔ خدمتی که افراد از آن استفاده می‌کنند می‌فرستد. بی‌نیاز از رضایت بازاریابی به همهٔ مخاطبانش می‌رسد.",
  "kernel_event.export_schedule.disabled.label":
    "خروجی زمان‌بندی‌شده خاموش شد چون سازنده‌اش دسترسی را از دست داد",
  "kernel_event.export_schedule.disabled.description":
    "وقتی یک خروجی زمان‌بندی‌شده خاموش می‌شود چون اپراتور سازنده‌اش دسترسی را از دست داده است. به اپراتورهایی که می‌توانند دوباره آن را بسازند فرستاده می‌شود.",
  "kernel_event.export_schedule.failing.label": "خروجی زمان‌بندی‌شده چند بار پیاپی شکست خورد",
  "kernel_event.export_schedule.failing.description":
    "وقتی یک خروجی زمان‌بندی‌شده چند بار پیاپی شکست می‌خورد؛ تلاش ادامه دارد. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.media.regeneration_completed.label": "نسخه‌های رسانه دوباره ساخته شد",
  "kernel_event.media.regeneration_completed.description":
    "وقتی اندازه‌های تصویر یک سیاست برای همهٔ کتابخانه دوباره ساخته شد، با شمار انجام‌شده، ردشده و ناموفق. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.media.scan.infected.label": "اسکنر در فایل بارگذاری‌شده بدافزار یافت",
  "kernel_event.media.scan.infected.description":
    "وقتی اسکنر ویروس در فایلی بارگذاری‌شده بدافزار پیدا می‌کند؛ فایل بی‌درنگ از دسترس خارج می‌شود. برای هر فایل یک پیام به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.notification.channel_down.label": "یک کانال اعلان از پاسخ بازماند",
  "kernel_event.notification.channel_down.description":
    "وقتی یک کانال اعلان پی‌درپی شکست می‌خورد و موقتاً کنار گذاشته می‌شود. هر بار از کار افتادن یک پیام دارد که به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.notification.rate_anomaly.label": "آهنگ غیرعادی ارسال اعلان",
  "kernel_event.notification.rate_anomaly.description":
    "وقتی در زمانی کوتاه اعلان‌های غیرعادی زیادی فرستاده می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.notification.spend_threshold.label": "هزینهٔ اعلان‌ها به آستانه رسید",
  "kernel_event.notification.spend_threshold.description":
    "وقتی هزینهٔ این ماه کانال‌های پولی، مانند پیامک، از آستانهٔ تعیین‌شده در تنظیمات می‌گذرد. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.ops.erasure_sweep.stuck.label":
    "پاک‌سازی به‌تعویق‌افتاده‌ای موعدش رسیده و انجام نشد",
  "kernel_event.ops.erasure_sweep.stuck.description":
    "وقتی موعد یک پاک‌سازی به‌تعویق‌افتاده رسیده و انجام‌شدنی نیست. تا وقتی ادامه دارد دست‌بالا روزی یک بار، به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.ops.export_quota.exceeded.label": "خروجی‌های یک اپراتور از آستانهٔ حجم گذشت",
  "kernel_event.ops.export_quota.exceeded.description":
    "وقتی خروجی‌های یک اپراتور از شمار ردیف مجاز یک دوره در تنظیمات می‌گذرد؛ جلوی چیزی گرفته نمی‌شود. برای هر اپراتور و دوره یک بار، به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.ops.media_scan.failing.label": "اسکنر ویروس از پاسخ بازمانده است",
  "kernel_event.ops.media_scan.failing.description":
    "وقتی چند اسکن ویروس پیاپی بی‌پاسخ می‌ماند؛ تا بازگشت اسکنر، فایل‌های تازه در دسترس نیستند. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.ops.upload_sweep.large.label":
    "پاک‌سازی بارگذاری‌های رهاشده شمار غیرعادی‌ای را حذف کرد",
  "kernel_event.ops.upload_sweep.large.description":
    "وقتی پاک‌سازی بارگذاری‌های رهاشده یکجا فایل‌های غیرعادی زیادی را حذف می‌کند. دست‌بالا روزی یک بار، به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.organization.invitation_accepted.label": "دعوت به سازمان پذیرفته شد",
  "kernel_event.organization.invitation_accepted.description":
    "وقتی کسی دعوت به یک سازمان را می‌پذیرد. به کسی که دعوت کرده فرستاده می‌شود.",
  "kernel_event.organization.invitation_sent.label": "دعوت به سازمان فرستاده شد",
  "kernel_event.organization.invitation_sent.description":
    "وقتی اپراتور کسی را به یک سازمان دعوت می‌کند. به نشانی دعوت‌شده فرستاده می‌شود، با پیوند پذیرش.",
  "kernel_event.organization.membership_removed.label": "عضویت در سازمان برداشته شد",
  "kernel_event.organization.membership_removed.description":
    "وقتی کسی از یک سازمان کنار گذاشته می‌شود. به همان شخص فرستاده می‌شود.",
  "kernel_event.organization.membership_suspended.label": "عضویت در سازمان معلق شد",
  "kernel_event.organization.membership_suspended.description":
    "وقتی دسترسی عضوی به یک سازمان معلق می‌شود. به همان عضو فرستاده می‌شود.",
  "kernel_event.organization.role_changed.label": "نقش در سازمان تغییر کرد",
  "kernel_event.organization.role_changed.description":
    "وقتی نقش عضوی در یک سازمان عوض می‌شود. به همان عضو فرستاده می‌شود.",
  "kernel_event.privacy.erasure_deferred.label":
    "پاک‌سازی بخشی به‌خاطر الزام قانونی به تعویق افتاد",
  "kernel_event.privacy.erasure_deferred.description":
    "وقتی داده‌های کسی پاک می‌شود ولی قانون نگه‌داشتن بخشی را الزام می‌کند. به همان شخص فرستاده می‌شود، با اینکه چه چیزی و تا کی می‌ماند.",
  "kernel_event.remark.mention.label": "در یادداشتی از شما نام برده شد",
  "kernel_event.remark.mention.description":
    "وقتی همکاری در یک یادداشت داخلی از اپراتوری نام می‌برد. به همان اپراتور فرستاده می‌شود.",
  "kernel_event.report_schedule.anomaly.label": "رقم گزارش زمان‌بندی‌شده از بازه‌اش بیرون رفت",
  "kernel_event.report_schedule.anomaly.description":
    "وقتی رقم زیر نظر یک گزارش زمان‌بندی‌شده از بازه‌اش بیرون می‌رود. تا بازگشت آن یک بار، به گیرندگان زمان‌بندی که اجازهٔ دیدن گزارش را دارند فرستاده می‌شود.",
  "kernel_event.report_schedule.delivered.label": "گزارش زمان‌بندی‌شده آماده است",
  "kernel_event.report_schedule.delivered.description":
    "وقتی یک گزارش زمان‌بندی‌شده اجرا شده و فایلش آماده است. به هر گیرندهٔ زمان‌بندی فرستاده می‌شود، با پیوند فایل.",
  "kernel_event.report_schedule.disabled.label":
    "زمان‌بندی خاموش شد چون سازنده‌اش دسترسی را از دست داد",
  "kernel_event.report_schedule.disabled.description":
    "وقتی یک گزارش زمان‌بندی‌شده خاموش می‌شود چون اپراتور سازنده‌اش دسترسی را از دست داده است. به اپراتورهایی که می‌توانند دوباره آن را بسازند فرستاده می‌شود.",
  "kernel_event.report_schedule.failed.label": "گزارش زمان‌بندی‌شده ارسال نشد",
  "kernel_event.report_schedule.failed.description":
    "وقتی یک گزارش زمان‌بندی‌شده به هیچ‌کس، یا به کمتر از گیرندگانش می‌رسد؛ زمان‌بندی روشن می‌ماند. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.report_schedule.recovered.label": "رقم گزارش زمان‌بندی‌شده به بازه‌اش برگشت",
  "kernel_event.report_schedule.recovered.description":
    "وقتی رقم زیر نظر یک گزارش زمان‌بندی‌شده به بازه‌اش برمی‌گردد. به کسانی که از بیرون رفتنش باخبر شده بودند فرستاده می‌شود.",
  "kernel_event.security.ip_block.created.label": "کنترل سوءاستفاده یک نشانی را مسدود کرد",
  "kernel_event.security.ip_block.created.description":
    "وقتی نشانی شبکه‌ای پس از تلاش‌های ناموفق پیاپی در یک کار حساس خودکار مسدود می‌شود. برای یک موج مسدودسازی یک پیام به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.system.event_delivery_failed.label": "یک رویداد دامنه تحویل نشد",
  "kernel_event.system.event_delivery_failed.description":
    "وقتی بخشی از سامانه پس از همهٔ تلاش‌ها نمی‌تواند به یک رویداد داخلی رسیدگی کند؛ رویداد نگه داشته می‌شود و می‌توان دوباره آن را اجرا کرد. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.system.upgrade_completed.label": "به‌روزرسانی انجام شد",
  "kernel_event.system.upgrade_completed.description":
    "وقتی به‌روزرسانی سامانه تمام می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.system.upgrade_failed.label": "به‌روزرسانی شکست خورد",
  "kernel_event.system.upgrade_failed.description":
    "وقتی به‌روزرسانی سامانه پیش از پایان متوقف می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "kernel_event.timeline.node_confirmed.label": "گامی از روند تأیید شد",
  "kernel_event.timeline.node_confirmed.description":
    "وقتی اپراتور گامی از روند یک رکورد، مانند مرحله‌ای از سفارش، را تأیید می‌کند. به صاحب آن رکورد فرستاده می‌شود.",
  "kernel_event.webhook_subscription.disabled.label": "یک اشتراک وب‌هوک خاموش شد",
  "kernel_event.webhook_subscription.disabled.description":
    "وقتی وب‌هوکی خاموش می‌شود چون گیرنده‌اش دیگر نیست یا سه روز پیاپی تنها خطا داده است. به نشانی‌های عملیات فرستاده می‌شود.",
};
