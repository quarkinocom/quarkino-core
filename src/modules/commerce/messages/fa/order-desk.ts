/** میز سفارش (M39) — پیام‌های اپراتوری که برای مشتری سفارش می‌سازد. */
export const faOrderDesk = {
  "order_state.draft": "پیش‌نویس",

  "order_desk.draft_not_found": "پیش‌نویس سفارشی با این شناسه وجود ندارد.",
  "order_desk.not_a_draft": "این سفارش پیش‌نویس نیست و نمی‌توان روی آن کار کرد.",
  "order_desk.lines_required": "یک پیش‌نویس دست‌کم به یک ردیف نیاز دارد.",
  "order_desk.email_required": "یک پیش‌نویس به ایمیل یا شمارهٔ تلفن مشتری نیاز دارد.",
  "order_desk.line_not_found": "چنین ردیفی روی این پیش‌نویس وجود ندارد.",
  "order_desk.line_unavailable": "{reference} دیگر در دسترس نیست و روی پیش‌نویس علامت خورد.",
  "order_desk.query_too_short": "برای جست‌وجو دست‌کم {min} نویسه بنویسید.",
  "order_desk.consent_required":
    "پیش از نهایی‌کردن، پذیرش مشتری را ثبت کنید — کانال و نسخهٔ دقیق متن.",
  "order_desk.free_line_title_required": "ردیف آزاد به عنوان نیاز دارد.",
  "order_desk.reason_required": "دلیلش را بنویسید — ثبت دلیل الزامی است.",
  "order_desk.free_line_negative":
    "ردیف آزاد نمی‌تواند منفی باشد؛ به‌جای آن از تخفیف سفارش استفاده کنید.",
  "order_desk.tax_class_unknown": "کلاس مالیاتی‌ای با نام {taxClassKey} وجود ندارد.",
  "order_desk.tax_class_not_applicable":
    "{taxClassKey} در جایی که این سفارش مشمول مالیات است نرخی ندارد.",
  "order_desk.free_line_over_bound":
    "بیش از سقف فروشگاه: {maxUnit} برای هر واحد یا {maxTotal} برای هر ردیف.",
  "order_desk.pricing_not_permitted": "شما اجازهٔ قیمت‌گذاری روی سفارش را ندارید.",
  "order_desk.override_negative": "قیمت توافقی نمی‌تواند منفی باشد.",
  "order_desk.version_required": "نسخه‌ای که خوانده‌اید را در سرآیند If-Match بفرستید.",
  "order_desk.version_stale":
    "شخص دیگری این پیش‌نویس را تغییر داده — شما نسخهٔ {expected} را خوانده بودید، اکنون {actual} است.",
  "order_desk.address_has_account":
    "{email} از قبل حساب دارد. سفارش را به نام خود نشانی ثبت کنید؛ مشتری پس از ورود آن را می‌بیند.",
  "order_desk.phone_has_account":
    "{phone} از قبل حساب دارد. سفارش را به نام خود شماره ثبت کنید؛ مشتری پس از ورود آن را به حسابش اضافه می‌کند.",
  "order_desk.phone_customer_exists": "{phone} از قبل حساب دارد — سفارش را به همان وصل کنید.",
  "order_desk.customer_exists": "{email} از قبل حساب دارد — سفارش را به همان وصل کنید.",
  "order_desk.effective_at_invalid": "این یک تاریخ نیست.",
  "order_desk.effective_at_future": "فروش نمی‌تواند در آینده رخ داده باشد.",
  "order_desk.effective_at_too_old": "این فروشگاه حداکثر {maxDays} روز عقب‌بردن تاریخ را می‌پذیرد.",
  "order_desk.referrer_unknown": "چنین شخصی برای ثبت اعتبار فروش وجود ندارد.",
  "order_desk.suppression_not_permitted": "شما اجازهٔ خاموش‌کردن اعلان‌های مشتری را ندارید.",
  "order_desk.hold_not_found": "چنین رزروی وجود ندارد.",
  "order_desk.hold_ends_with_order":
    "این رزرو با سفارشش پایان می‌یابد، نه در تاریخی مشخص. برای آزاد کردن کالا، سفارش را لغو کنید.",
  "order_desk.hold_not_active": "این رزرو دیگر فعال نیست.",
  "order_desk.hold_already_expired": "این رزرو منقضی شده و قابل تمدید نیست.",
  "order_desk.hold_extension_invalid": "مشخص کنید چند ساعت تمدید شود.",
  "order_desk.hold_extension_over_bound":
    "بیش از سقف فروشگاه: {maxExtension} ساعت در هر تمدید و {maxLifetime} ساعت در مجموع.",
  "order_desk.piece_already_on_draft": "این قطعه از قبل روی این پیش‌نویس هست.",
  "order_desk.payment_amount_invalid": "مبلغی مثبت وارد کنید.",
  "order_desk.payment_exceeds_owed": "این بیش از {owed} باقی‌ماندهٔ این سفارش است.",
  "payment_link.not_found": "چنین پیوند پرداختی وجود ندارد.",
  "payment_link.unusable": "این پیوند پرداخت قابل استفاده نیست.",
  "order_desk.edit_state_unknown":
    "این سفارش در وضعیتی است که گردش‌کار دیگر نمی‌شناسد؛ چیزی قابل ویرایش نیست.",
  "order_desk.edit_terminal": "این سفارش پایان یافته و قابل ویرایش نیست.",
  "order_desk.finalise_required":
    "این پیش‌نویس با نهایی‌سازی به سفارش تبدیل می‌شود؛ همان‌جا رضایت ثبت می‌شود و شماره می‌گیرد.",
  "order_desk.coupon_lost":
    "کد {code} دیگر اعمال نمی‌شود و مبلغ کل عوض شده است. پیش‌نویس را دوباره باز کنید، به مشتری بگویید و سپس نهایی کنید.",
  "order_desk.adjustment_one_of": "یا درصد بفرستید یا مبلغ، نه هر دو.",
  "order_desk.edit_draft":
    "این سفارش هنوز پیش‌نویس است. آن را در خود پیش‌نویس تغییر دهید؛ کالاهایش همان‌جا نگه داشته می‌شوند.",
  "order_desk.edited_line_added": "«{title}» اضافه شد",
  "order_desk.edited_line_removed": "«{title}» حذف شد",
  "order_desk.edited_address": "نشانی تحویل اصلاح شد",
  "order_desk.edit_lines_frozen": "کالا از دست ما خارج شده — ردیف‌ها دیگر تغییر نمی‌کنند.",
  "order_desk.edit_address_frozen": "این سفارش هم‌اکنون نزد پیک است.",
  "order_desk.edit_invoiced":
    "برای این سفارش فاکتور صادر شده؛ پیش از تغییر مبلغ به اعلامیهٔ بستانکار نیاز است.",
  "order_desk.customer_not_found": "مشتری‌ای با این شناسه وجود ندارد.",
  "order_desk.piece_unavailable": "{reference} دیگر در دسترس نیست، بنابراین پیش‌نویس تغییری نکرد.",
  "order_desk.piece_not_sellable": "{reference} قابل فروش نیست.",
  "order_desk.piece_taken":
    "{reference} برای شخص دیگری نگه داشته شده یا فروخته شده است، بنابراین چیزی تغییر نکرد.",
  "order_desk.draft_expired":
    "مهلت این پیش‌نویس تمام شده و دیگر سفارش نمی‌شود. پیش‌نویس تازه‌ای باز کنید.",
  "order_desk.hold_belongs_to_order":
    "{reference} را {orderNumber} نگه داشته است، نه یک سبد خرید. ابتدا آن را از همان سفارش بردارید.",
  // Handover — who received the goods, and when (M50 T50.7, #280).
  "order_desk.handover_not_placed": "سفارشی که ثبت نشده نمی‌تواند تحویل داده شده باشد.",
  "order_desk.handover_recipient_required": "مشخص کنید کالا را چه کسی تحویل گرفته است.",
  "order_desk.handed_over_at_invalid": "این یک تاریخ نیست.",
  "order_desk.handed_over_at_future": "تحویل کالا نمی‌تواند در آینده رخ داده باشد.",
  "order_desk.handed_over_at_too_old":
    "این فروشگاه حداکثر {maxDays} روز عقب‌بردن تاریخ را می‌پذیرد.",
} as const;
