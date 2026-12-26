/** Persian catalog — account security (2FA / step-up / WebAuthn / sessions). */
export const faSecurity: Readonly<Record<string, string>> = {
  "security.2fa_setup_first": "پیش از فعال‌سازی، ابتدا راه‌اندازی ورود دو‌مرحله‌ای را آغاز کنید.",
  "security.2fa_code_invalid": "این کد نامعتبر است. کد فعلی را از برنامهٔ احرازگر خود وارد کنید.",
  "security.2fa_not_enabled": "ورود دو‌مرحله‌ای فعال نیست.",
  "security.password_incorrect": "رمز عبور شما نادرست است.",
  "security.step_up_nothing_to_prove":
    "این حساب رمز عبور یا مرحلهٔ دوم برای تأیید ندارد. ابتدا یکی را در تنظیمات امنیتی اضافه کنید.",
  "security.step_up_phone_code_required":
    "با کدی که به تلفن شما می‌فرستیم تأیید کنید: ابتدا یک کد درخواست کنید.",
  "security.step_up_phone_code_invalid": "این کد درست نیست. {attemptsLeft} تلاش باقی مانده است.",
  "security.step_up_phone_code_expired":
    "این کد منقضی شده یا تلاش‌هایش تمام شده است. کد تازه‌ای بخواهید.",
  "security.step_up_phone_code_too_often":
    "کدهای زیادی درخواست شده است. کمی صبر کنید و دوباره تلاش کنید.",
  "security.step_up_phone_changed_recently":
    "شماره تلفن شما به‌تازگی تأیید شده است و هنوز کد به آن نمی‌تواند هویت شما را تأیید کند. به‌جای آن دوباره وارد شوید.",
  "security.step_up_phone_not_offered":
    "این حساب با رمز عبور یا مرحلهٔ دوم تأیید می‌شود، نه با کد به تلفن.",
  "security.step_up_phone_unavailable": "اکنون نمی‌توانیم کدی به تلفن شما بفرستیم.",
  "security.step_up_passkey_only":
    "این حساب با کلید عبور محافظت می‌شود. با یکی از کدهای بازیابی خود تأیید کنید.",
  "security.code_invalid": "این کد نامعتبر است.",
  "security.webauthn_challenge_expired": "چالش ثبت‌نام منقضی شد — دوباره شروع کنید.",
  "security.webauthn_challenge_used": "این ثبت‌نام پیش‌تر استفاده شده است؛ دوباره شروع کنید.",
  "security.webauthn_challenge_invalid": "چالش ثبت‌نام نامعتبر است.",
  "security.webauthn_verify_failed": "تأیید کلید امنیتی ممکن نشد.",
  "security.webauthn_credential_not_found": "اعتبارنامه پیدا نشد.",
  "security.webauthn_no_passkeys": "هیچ پس‌کیدی ثبت نشده است.",
  "security.session_not_found": "نشست پیدا نشد.",
  "security.trusted_device_not_found": "دستگاه مورد اعتماد پیدا نشد.",
  "security.invalid_two_factor_challenge": "چالش دومرحله‌ای نامعتبر یا منقضی‌شده است.",
  "security.webauthn_verification_failed": "تأیید WebAuthn ناموفق بود.",
  "security.activity.sign_in": "ورود",
  "security.activity.sign_in_failed": "تلاش ناموفق برای ورود",
  "security.activity.sign_in_failed.bad_password": "ورود ناموفق — رمز نادرست",
  "security.activity.sign_in_failed.unknown_account": "ورود ناموفق — حساب ناشناخته",
  "security.activity.sign_in_failed.inactive": "ورود ناموفق — حساب فعال نیست",
  "security.activity.sign_in_failed.twofa_failed": "ورود ناموفق — عامل دوم پذیرفته نشد",
  "security.activity.sign_in_failed.locked": "ورود ناموفق — حساب موقتاً قفل است",
  "security.activity.sign_in_failed.rate_limited": "ورود ناموفق — تلاش بیش از حد",
  "security.activity.sign_in_failed.expired": "ورود رد شد — رمز عبور منقضی شده است",
  "security.activity.sign_in_failed.twofa_required": "ورود در انتظار مرحلهٔ دوم",
  "security.activity.sign_in_failed.risk_challenged": "ورود تا تأیید با کد نگه داشته شد",
  "security.activity.sign_in_failed.risk_challenge_failed": "ورود ناموفق — کد تأیید پذیرفته نشد",
  "security.activity.sign_in_failed.challenge_reused":
    "ورود ناموفق — یک مرحلهٔ ورود دو بار به کار رفت",
  "security.activity.sign_in_failed.otp_failed": "ورود ناموفق — کد نادرست یا منقضی",
  "security.activity.two_factor_enabled": "ورود دو‌مرحله‌ای روشن شد",
  "security.activity.two_factor_disabled": "ورود دو‌مرحله‌ای خاموش شد",
  "security.activity.passkey_added": "یک کلید عبور افزوده شد",
  "security.activity.passkey_removed": "یک کلید عبور حذف شد",
  "security.activity.recovery_codes_regenerated": "کدهای بازیابی جایگزین شدند",
  "security.activity.password_reset_requested": "درخواست بازنشانی رمز عبور ثبت شد",
  "security.activity.password_reset_completed": "رمز عبور با بازنشانی تغییر کرد",
  "security.activity.password_set": "رمز عبور تعیین شد",
  "security.activity.password_changed": "رمز عبور تغییر کرد",
  "security.activity.password_removed": "رمز عبور حذف شد",
  "security.activity.session_ended_by_reuse":
    "یک نشست پایان یافت، چون یکی از توکن‌های ورود آن دو بار به کار رفت",
  "security.activity.support_access_started": "پشتیبانی وارد حساب شما شد",
  "security.activity.support_access_ended": "پشتیبانی از حساب شما خارج شد",
  "security.activity.session_ended_by_support": "یک نشست ورود توسط پشتیبانی بسته شد",
  "security.activity.all_sessions_ended_by_support": "همهٔ نشست‌های ورود توسط پشتیبانی بسته شدند",
  "security.activity.second_factor_removed_by_support": "مرحلهٔ دوم ورود شما توسط پشتیبانی حذف شد",
  "security.second_factor_is_the_instances":
    "حذف مرحلهٔ دوم ورود یک نفر فقط بر عهدهٔ اپراتورهای خود سامانه است.",
  "security.second_factor_not_your_own":
    "نمی‌توانید مرحلهٔ دوم ورود خودتان را از اینجا حذف کنید. از تنظیمات امنیتی حساب خود استفاده کنید.",
  "security.activity.email_changed": "نشانی ایمیل تغییر کرد",
  "security.activity.phone_changed_by_support":
    "پشتیبانی شمارهٔ تلفن را تغییر داد یا درخواست تغییرش را داد",
  "security.activity.phone_put_in_force_by_support": "پشتیبانی شمارهٔ تلفن را ثبت کرد",
  "security.activity.account_reactivated": "حساب دوباره فعال شد",
  "security.activity.account_deactivated": "حساب غیرفعال شد",
  "security.support_visit_not_found": "چنین بازدید پشتیبانی‌ای وجود ندارد.",
  "security.instance_only":
    "تلاش‌های ورود و نشانی‌های مسدودشده از آنِ کل سامانه‌اند. برای کار با آن‌ها به سازمان اصلی سامانه بروید.",
  "security.support_visit.recording_counted":
    "اقدامات انجام‌شده در طول بازدید ثبت می‌شوند. آنچه پشتیبان «خوانده» فقط شمارش می‌شود (چند رکورد و از چه نوع)، نه محتوا. فهرست خالی یعنی اقدامی ثبت نشده، نه اینکه هیچ اتفاقی نیفتاده.",
  "security.support_visit.recording_none":
    "اقدامات انجام‌شده در طول بازدید ثبت می‌شوند. برای این بازدید هیچ خواندنی شمارش نشده است. فهرست خالی یعنی اقدامی ثبت نشده، نه اینکه هیچ اتفاقی نیفتاده.",
};
