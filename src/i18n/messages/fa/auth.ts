/** Persian catalog — auth / OTP / token / session-identity (M27 T27.6 batch A). */
export const faAuth: Readonly<Record<string, string>> = {
  "auth.user_gone": "این کاربر دیگر وجود ندارد.",
  "auth.current_password_incorrect": "رمز عبور فعلی نادرست است.",
  "auth.password_reset_invalid":
    "این پیوند بازنشانی رمز عبور دیگر معتبر نیست. یک درخواست تازه بفرستید.",
  "auth.refresh_invalid": "توکن تازه‌سازی نامعتبر است.",
  "auth.handoff_invalid": "این پیوند ورود دیگر معتبر نیست. پیوند تازه‌ای بخواهید.",
  "auth.refresh_expired": "توکن تازه‌سازی منقضی شده است.",
  "auth.refresh_missing": "توکن تازه‌سازی ارسال نشده است.",
  "auth.otp.wrong_code": "این کد درست نیست. آن را بررسی و دوباره تلاش کنید.",
  "auth.otp.expired": "این کد دیگر معتبر نیست. کد تازه‌ای درخواست کنید.",
  "auth.otp.too_many_attempts": "کدِ نادرست بیش از حد وارد شد. کد تازه‌ای درخواست کنید.",
  "auth.otp.too_soon":
    "همین حالا کدی فرستاده شد. {seconds} ثانیهٔ دیگر می‌توانید دوباره درخواست کنید.",
  "auth.otp.identifier_not_allowed": "در این سامانه کد ورود به این نوع نشانی فرستاده نمی‌شود.",
  "auth.otp.identifier_invalid": "این نه نشانی ایمیل است و نه شمارهٔ تلفن.",
  "auth.otp.channel_unavailable": "در حال حاضر کد ورود از این راه فرستاده نمی‌شود.",
  "auth.otp.code_length": "کد {length} رقم دارد.",
  "auth.otp_no_active_code": "کد فعالی برای این ایمیل وجود ندارد. یک کد جدید درخواست کنید.",
  // Session / admin-area guards + Google credential (M27 T27.9 batch D).
  "auth.origin_not_allowed": "این درخواست از سایتی آمده که اجازه ندارد به‌جای شما کاری انجام دهد.",
  "auth.missing_or_invalid_access_token": "توکن دسترسی وجود ندارد یا نامعتبر است.",
  "auth.access_expired": "توکن دسترسی منقضی شده است. نشست را تازه‌سازی کنید.",
  "auth.two_transports":
    "این درخواست هم کوکی نشست دارد و هم سرآیند Authorization. فقط یکی را بفرستید.",
  "auth.administrator_access_required": "دسترسی مدیر لازم است.",
  "auth.you_do_not_have_permission_to": "شما اجازهٔ دسترسی به این بخش را ندارید.",
  "auth.invalid_or_expired_google_credential": "اعتبارنامهٔ گوگل نامعتبر یا منقضی شده است.",
  "auth.google_credential_is_missing_required_profile":
    "اعتبارنامهٔ گوگل فیلدهای نمایه‌ای موردنیاز را ندارد.",
  "auth.this_google_account_s_email_address": "نشانی ایمیل این حساب گوگل تأیید نشده است.",
  "auth.refresh_reused":
    "این نشست به‌عنوان اقدام احتیاطی پایان یافت، چون یکی از توکن‌های ورود آن دو بار به کار رفت. لطفاً دوباره وارد شوید.",
  "auth.invalid_credentials": "ایمیل یا رمز عبور نادرست است.",
  "auth.impersonated_session_cannot_be_refreshed":
    "نشست پشتیبانی تمدیدشدنی نیست. از حالت جعل هویت خارج شوید و دوباره وارد شوید.",
  "auth.support_session_cannot_use_the_admin_area":
    "نشست پشتیبانی به بخش مدیریت دسترسی ندارد. اول از حالت جعل هویت خارج شوید.",
  "auth.support_session_has_ended": "این نشست پشتیبانی پایان یافته است.",
  "auth.this_is_not_a_support_session": "این یک نشست پشتیبانی نیست.",
  "auth.the_support_session_could_not_be_ended":
    "پایان‌دادن به نشست پشتیبانی ممکن نشد. دوباره تلاش کنید.",
  "auth.a_support_session_may_not_do_this":
    "نشست پشتیبانی نمی‌تواند اطلاعات ورود یا هویت این حساب را تغییر دهد.",
  "auth.this_sign_in_method_is_not_available": "این روش ورود در این سایت فعال نیست.",
  "auth.password_too_short": "رمز عبور خیلی کوتاه است.",
  "auth.password_too_long": "رمز عبور خیلی بلند است.",
  "auth.password_needs_lower_case": "رمز عبور به حرف کوچک انگلیسی نیاز دارد.",
  "auth.password_needs_upper_case": "رمز عبور به حرف بزرگ انگلیسی نیاز دارد.",
  "auth.password_needs_a_digit": "رمز عبور به رقم نیاز دارد.",
  "auth.password_needs_a_symbol": "رمز عبور به نویسهٔ نمادین نیاز دارد.",
  "auth.password_is_known_to_be_breached":
    "این رمز در فهرست‌های عمومی نشت‌شده هست. رمز دیگری انتخاب کنید.",
  "auth.password_was_used_recently": "این رمز را اخیراً استفاده کرده‌اید. رمز دیگری انتخاب کنید.",
  "auth.password_has_expired": "رمز عبور شما منقضی شده و پیش از ورود باید تغییر کند.",
  "auth.password_change_required":
    "رمز عبور شما را کس دیگری تعیین کرده است. پیش از ادامه، رمز خودتان را انتخاب کنید.",
  "auth.new_password_must_differ": "رمزی متفاوت با رمز فعلی‌تان انتخاب کنید.",
  "auth.password_sign_in_is_not_offered": "در این سایت با رمز عبور وارد نمی‌شوید.",
  "auth.current_password_required": "برای تغییر رمز عبور، رمز فعلی‌تان را وارد کنید.",
  "auth.operator_password_is_changed_in_the_panel":
    "رمز عبور حساب کارکنان در پنل مدیریت تغییر می‌کند.",
  "auth.password_changed_meanwhile":
    "هم‌زمان با این درخواست، درخواست دیگری رمز عبور شما را تغییر داد. دوباره تلاش کنید.",
  "auth.password_is_the_only_way_in":
    "رمز عبور تنها راه ورود به این حساب است. پیش از حذف آن، ایمیل یا شماره‌ای اضافه کنید که کد ورود به آن برسد.",
};
