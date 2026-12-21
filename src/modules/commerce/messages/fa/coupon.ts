/** Persian catalog — coupons: admin, apply, and engine/gate rejection reasons (M27 T27.8 batch C). */
export const faCoupon: Readonly<Record<string, string>> = {
  // ── admin / apply ────────────────────────────────────────────────────────
  "coupon.not_found": "کوپن یافت نشد.",
  "coupon.not_on_order": "این سفارش کد {code} را ندارد.",
  "coupon.release_share_unknown":
    "این سفارش چند کد تخفیف دارد و سهم {code} به‌تنهایی ثبت نشده است، بنابراین نمی‌توان آن را جداگانه آزاد کرد.",
  "coupon.release_not_a_redemption":
    "این یک پیش‌نویس است؛ کد آن هرگز استفاده نشده — آن را از خود پیش‌نویس بردارید.",
  "coupon.code_exists": "کوپنی با این کد از قبل وجود دارد.",
  "coupon.rules_governed_by_rulebook":
    "شرایط این کد از نسخه منتشرشده قانون‌نامه می‌آید، پس تغییر آن‌ها اینجا اثری ندارد. قانون‌نامه {rulebookId} را ویرایش و نسخه تازه‌ای منتشر کنید.",
  "coupon.code_invalid": "این کد معتبر نیست.",
  "coupon.not_eligible_cart": "این کد برای سبد خرید شما واجد شرایط نیست.",
  "coupon.no_longer_available": "این کد دیگر در دسترس نیست.",
  "coupon.no_longer_eligible": "این کد دیگر واجد شرایط نیست.",
  // سقف چندکدی (M29 T29.12)
  "coupon.already_applied": "این کد از قبل روی سبد شما اعمال شده است.",
  "coupon.max_per_cart": "برای هر سبد حداکثر {max} کد می‌توانید استفاده کنید.",
  "coupon.codes_disabled": "کد تخفیف در دسترس نیست.",
  // ── engine ───────────────────────────────────────────────────────────────
  "coupon.not_active": "این کد فعال نیست.",
  "coupon.unknown_rule": 'قانون ناشناخته "{type}".',
  "coupon.ineligible_generic": "این کد واجد شرایط نیست.",
  // ── gate rejection reasons ───────────────────────────────────────────────
  "coupon.min_subtotal": "برای استفاده از این کد حداقل {amount} خرید کنید.",
  "coupon.min_items": "برای استفاده از این کد حداقل {count} کالا اضافه کنید.",
  "coupon.no_eligible_items": "هیچ کالای واجد شرایطی برای این کد در سبد خرید شما نیست.",
  "coupon.not_active_yet": "این کد هنوز فعال نشده است.",
  "coupon.expired": "این کد منقضی شده است.",
  "coupon.usage_limit_reached": "این کد به سقف استفادهٔ خود رسیده است.",
  "coupon.usage_limit_reached_customer": "شما قبلاً از این کد به تعداد مجاز استفاده کرده‌اید.",
  "coupon.signin_to_use": "برای استفاده از این کد وارد شوید.",
  "coupon.signin_welcome": "برای استفاده از این کد خوش‌آمدگویی وارد شوید.",
  "coupon.first_orders_only": "این کد فقط برای اولین سفارش‌هاست.",
  "coupon.not_on_account": "این کد برای حساب شما در دسترس نیست.",
  "coupon.members_only": "این کد فقط برای اعضاست.",
  "coupon.already_used": "شما قبلاً از این کد استفاده کرده‌اید.",
  "coupon.wrong_currency": "این کد برای واحد پول شما معتبر نیست.",
  "coupon.wrong_destination": "این کد برای مقصد شما معتبر نیست.",
  "coupon.wrong_customer_group": "این کد برای نوع حساب شما معتبر نیست.",
  "coupon.rulebook_not_found": "دفترچه قوانین کوپن پیدا نشد.",
  "coupon.rulebook_version_immutable":
    "نسخه {version} منتشر شده و قابل تغییر نیست. نسخه جدیدی منتشر کنید.",
  "coupon.rulebook_draft_invalid": "این پیش‌نویس قابل انتشار نیست: {reason}",
  "coupon.not_in_audience":
    "\u0627\u06cc\u0646 \u06a9\u062f \u0645\u062e\u0635\u0648\u0635 \u06af\u0631\u0648\u0647 \u062e\u0627\u0635\u06cc \u0627\u0632 \u0645\u0634\u062a\u0631\u06cc\u0627\u0646 \u0627\u0633\u062a.",
  "coupon.audience_view_not_found":
    "\u0622\u0646 \u0646\u0645\u0627\u06cc \u0630\u062e\u06cc\u0631\u0647\u200c\u0634\u062f\u0647 \u067e\u06cc\u062f\u0627 \u0646\u0634\u062f.",
  "coupon.rulebook_audience_invalid":
    "\u0627\u06cc\u0646 \u0645\u062e\u0627\u0637\u0628 \u0642\u0627\u0628\u0644 \u0627\u0646\u062a\u0634\u0627\u0631 \u0646\u06cc\u0633\u062a: {reason}",
  "coupon.rulebook_audience_missing":
    "\u0627\u06cc\u0646 \u067e\u06cc\u0634\u200c\u0646\u0648\u06cc\u0633 \u0628\u0631 \u0627\u0633\u0627\u0633 \u0645\u062e\u0627\u0637\u0628 \u0645\u062d\u062f\u0648\u062f \u0634\u062f\u0647 \u0627\u0645\u0627 \u0645\u062e\u0627\u0637\u0628\u06cc \u0645\u0639\u0631\u0641\u06cc \u0646\u06a9\u0631\u062f\u0647\u061b \u067e\u0633 \u0647\u06cc\u0686\u200c\u06a9\u0633 \u0646\u0645\u06cc\u200c\u062a\u0648\u0627\u0646\u062f \u0622\u0646 \u0631\u0627 \u0627\u0633\u062a\u0641\u0627\u062f\u0647 \u06a9\u0646\u062f. \u06cc\u06a9 \u0646\u0645\u0627\u06cc \u0630\u062e\u06cc\u0631\u0647\u200c\u0634\u062f\u0647 \u0627\u0646\u062a\u062e\u0627\u0628 \u06a9\u0646\u06cc\u062f \u06cc\u0627 \u0642\u0627\u0646\u0648\u0646 AUDIENCE \u0631\u0627 \u0628\u0631\u062f\u0627\u0631\u06cc\u062f.",
  "coupon.bulk_code_exists":
    "\u06a9\u062f {code} (\u0634\u0645\u0627\u0631\u0647 {index} \u062f\u0631 \u0627\u06cc\u0646 \u062f\u0633\u062a\u0647) \u0627\u0632 \u0642\u0628\u0644 \u0648\u062c\u0648\u062f \u062f\u0627\u0631\u062f. \u0647\u06cc\u0686 \u06a9\u062f\u06cc \u0633\u0627\u062e\u062a\u0647 \u0646\u0634\u062f.",
  "coupon.bulk_code_duplicated":
    "\u06a9\u062f {code} \u062f\u0648 \u0628\u0627\u0631 \u062f\u0631 \u0627\u06cc\u0646 \u062f\u0633\u062a\u0647 \u0622\u0645\u062f\u0647 \u0627\u0633\u062a \u2014 \u0634\u0645\u0627\u0631\u0647 {first} \u0648 \u0634\u0645\u0627\u0631\u0647 {index}.",
  "coupon.rulebook_version_taken":
    "نسخه {version} در حین انتشار شما توسط کس دیگری منتشر شد. دفترچه را دوباره بارگیری کنید و دوباره منتشر کنید.",
  "coupon.destination_unknown":
    "برای اینکه بدانیم این کد اعمال می‌شود، مقصد را مشخص کنید. این کد فقط برای برخی مکان‌ها است.",
};
