/**
 * Persian catalog — abuse control: address blocks (M47 T47.3). Mirrors
 * `en/ip-block.ts` key for key.
 */
export const faIpBlock: Readonly<Record<string, string>> = {
  // --- abuse control (T47.3a, T47.3d) ---------------------------------------
  "ip_block.sensitive_action.auth.sign_in": "ورود به حساب",
  "ip_block.sensitive_action.auth.otp_request": "درخواست کد یک‌بارمصرف",
  "ip_block.sensitive_action.auth.otp_verify": "وارد کردن کد یک‌بارمصرف",
  "ip_block.sensitive_action.auth.password_reset": "بازنشانی رمز عبور",
  "ip_block.sensitive_action.commerce.payment_attempt": "تلاش برای پرداخت",
  "ip_block.sensitive_action.media.public_upload": "بارگذاری فایل از بخش عمومی",
  "ip_block.sensitive_action.engagement.form_submission": "ارسال فرم",
  "ip_block.sensitive_action.engagement.reaction": "واکنش به محتوا",
  "ip_block.not_found": "چنین مسدودسازی‌ای وجود ندارد.",
  "ip_block.must_confirm":
    "این مسدودسازی نشانی خود شما یا بازه‌ای بسیار بزرگ را در بر می‌گیرد. برای ادامه آن را تأیید کنید.",
  "ip_block.already_lifted": "این مسدودسازی پیش‌تر برداشته شده است.",
  "ip_block.target_exactly_one": "یا یک نشانی را مسدود کنید یا یک بازه؛ نه هر دو و نه هیچ‌کدام.",
  "ip_block.address_invalid": "این نشانی IP معتبر نیست.",
  "ip_block.cidr_invalid": "این بازهٔ نشانی معتبر نیست.",
  "ip_block.action_unknown": "این مورد جزو کنش‌های حساس تعریف‌شده نیست.",
  "ip_block.reason_required": "دلیل را بنویسید؛ ماه‌ها بعد کسی آن را خواهد خواند.",
  "ip_block.expiry_invalid": "تاریخ انقضای واردشده معتبر نیست.",
  "ip_block.expiry_in_past":
    "زمان انقضا باید در آینده باشد. مسدودسازی نمی‌تواند دائمی باشد — نشانی‌های مشترک باعث می‌شوند مسدودسازی به افرادی برسد که کاری نکرده‌اند.",
};
