/** Persian catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const faCommerceSettingLabels: Readonly<Record<string, string>> = {
  "commerce_setting.best_selling_window_days.label":
    "روزهایی که مرتب‌سازی پرفروش‌ها سفارش‌های پرداخت‌شده را می‌شمارد (۱ تا ۳۶۵)",
  "commerce_setting.checkout_auto_reserve.label":
    "(منسوخ، قاعده‌های فروش را ببینید) رزرو خودکار قطعه‌ها هنگام پرداخت",
  "commerce_setting.checkout_guest_contact.label": "خرید مهمان چه راه تماسی می‌خواهد",
  "commerce_setting.checkout_guest_contact.option.email": "ایمیل",
  "commerce_setting.checkout_guest_contact.option.either": "ایمیل یا شمارهٔ تلفن",
  "commerce_setting.checkout_guest_contact.option.phone": "شمارهٔ تلفن",
  "commerce_setting.checkout_guest_enabled.label":
    "(منسوخ، قاعده‌های فروش را ببینید) اجازهٔ خرید مهمان (بی‌حساب)",
  "commerce_setting.commerce_discretionary_discount_alert.label":
    "هشدار به عملیات وقتی اپراتوری تخفیف دلخواه می‌دهد",
  "commerce_setting.commerce_exchange_rate_stale_alert.label":
    "هشدار به عملیات وقتی یک نرخ ارز کهنه شده",
  "commerce_setting.commerce_sale_rules_changed_alert.label":
    "هشدار به عملیات وقتی قاعده‌های فروش تغییر می‌کنند",
  "commerce_setting.commerce_shipping_rate_unquotable_alert.label":
    "هشدار به عملیات وقتی یک روش ارسال نمی‌تواند نرخ بدهد",
  "commerce_setting.commerce_stock_drift_alert.label":
    "هشدار به عملیات وقتی موجودی شمرده و موجودی ثبت‌شده از هم فاصله می‌گیرند",
  "commerce_setting.commerce_stock_low_alert.label":
    "هشدار به عملیات وقتی موجودی یک محصول کم می‌شود",
  "commerce_setting.commerce_tax_rate_expiring_alert.label":
    "هشدار به عملیات وقتی نرخ مالیاتی بی‌جانشین رو به پایان است",
  "commerce_setting.commerce_tax_rate_expiring_days.label":
    "روزهای پیش رو که آن هشدار نگاه می‌کند (۱ یا بیشتر)",
  "commerce_setting.group.commerce_warranty": "گارانتی",
  "commerce_setting.inventory_serial_verification_enabled.label":
    "هر کسی می‌تواند اصالت یک شمارهٔ سریال را بررسی کند (عمومی)",
  "commerce_setting.inventory_serial_verification_fields.label":
    "آنچه آن بررسی فراتر از «اصل» می‌گوید (`productTitle`، `condition`، `acquiredAt`، `state`؛ با ویرگول)",
  "commerce_setting.membership_allowance_low_percent.label":
    "خبردادن به عضو از کم‌شدن سهمیه‌اش در این درصدِ باقی‌مانده (۰ تا ۱۰۰)",
  "commerce_setting.membership_charge_notice_days.label":
    "روزها پیش از برداشت تمدید که به عضو خبر داده می‌شود (۰ یا بیشتر)",
  "commerce_setting.membership_dunning_attempts.label":
    "تلاش‌های تمدید روی هم، نخستین هم شمرده (۱ یا بیشتر)",
  "commerce_setting.membership_dunning_spacing_days.label":
    "روزهای انتظار پیش از هر تلاش تمدید بعدی (عددهای صحیح با ویرگول؛ آخری تکرار می‌شود)",
  "commerce_setting.membership_grace_days.label":
    "روزهایی که عضویتِ منقضی دسترسی‌اش را نگه می‌دارد (۰ یا بیشتر)",
  "commerce_setting.membership_lapse_threshold_days.label":
    "روزهای پرداخت‌نشده پیش از منقضی‌شدن عضویت (۰ یا بیشتر)",
  "commerce_setting.order_close_after_days.label":
    "بستن سفارش‌های پایان‌یافته پس از (روز): ۹۰ پیشنهاد می‌شود، خالی یعنی فقط دستی",
  "commerce_setting.order_number_format.label": "شکل شمارهٔ سفارش‌های تازه",
  "commerce_setting.order_number_format.option.digits": "هشت رقم تصادفی، آسان برای خواندن و نوشتن",
  "commerce_setting.order_number_format.option.sequence":
    "پیشوند، سال، شمارندهٔ پشت‌سرهم و پنج نویسه",
  "commerce_setting.order_number_prefix.label":
    "پیشوند شمارهٔ سفارش در شکل شمارنده‌دار (حرف بزرگ، رقم و خط تیره)؛ شمارهٔ هشت‌رقمی پیشوند ندارد",
  "commerce_setting.payment_term_days.label": "مهلت پیش‌فرض پرداخت (روز از صدور)",
  "commerce_setting.report_source.label": "جایی که گزارش مالیات رقم‌هایش را از آن می‌خواند",
  "commerce_setting.report_source.option.documents": "سندهای مالی",
  "commerce_setting.report_source.option.orders": "سفارش‌ها",
  "commerce_setting.reserve_enabled.label": "(منسوخ، قاعده‌های فروش را ببینید) فعال‌کردن رزرو قطعه",
  "commerce_setting.reserve_ttl_hours.label":
    "(منسوخ، قاعده‌های فروش را ببینید) مدت نگه‌داشتن رزرو (ساعت)",
  "commerce_setting.shipping_vat_inclusive.label":
    "(منسوخ، قاعده‌های فروش را ببینید) هزینهٔ ارسال با مالیات بر ارزش افزوده حساب شود",
  "commerce_setting.vat_id_provider.label":
    "مرجعی که شماره‌های مالیات بر ارزش افزوده را تأیید می‌کند",
  "commerce_setting.vat_id_provider.option.none": "هیچ (یک مدیر دستی تأیید می‌کند)",
  "commerce_setting.vat_id_provider.option.vies": "VIES (کمیسیون اروپا)",
  "commerce_setting.waitlist_claim_window_hours.label":
    "ساعت‌هایی که منتظرِ آگاه‌شده می‌تواند قطعه را بگیرد (۱ یا بیشتر)",
  "commerce_setting.warranty_months.label": "مدت گارانتی به ماه",
  "commerce_setting.order_number_format.search_words": "شماره سفارش, کد سفارش",
  "commerce_setting.warranty_months.search_words": "گارانتی, ضمانت",
  "commerce_setting.checkout_guest_contact.search_words": "مهمان, بدون ثبت‌نام",
};
