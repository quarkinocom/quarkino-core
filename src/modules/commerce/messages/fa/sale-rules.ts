/** Persian catalog — sale rules (M29 T29.2). */
export const faSaleRules: Readonly<Record<string, string>> = {
  "sale_rules.rules_are_the_instances":
    "قوانین فروش میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه، یا کسی که مجوزش همهٔ سازمان‌ها را در بر می‌گیرد، می‌تواند آن‌ها را تغییر دهد.",
  "sale_rules.not_enabled": "«{type}» یک گونهٔ محتوای فروشگاهی نیست.",
  "sale_rules.stale_write": "این قوانین بعد از بارگذاری شما تغییر کرده‌اند — دوباره بارگذاری کنید.",
  "sale_rules.panel_forbidden": "اجازهٔ تغییر این قوانین را ندارید: {fields}.",
  "sale_rules.type_is_a_shop": "فروشگاه‌بودن این نوع محتوا",
  "sale_rules.panel_unavailable": "این قانون به ماژولی تعلق دارد که خاموش است.",
  "sale_rules.field_unknown": "چنین قانونی تعریف نشده است.",
  "sale_rules.field_unavailable": "تا وقتی گزینهٔ وابسته تنظیم نشود، این قانون در دسترس نیست.",
  "sale_rules.field_not_writable": "این مورد فقط اطلاع‌رسانی است و قابل تغییر نیست.",
  "sale_rules.field_required": "این قانون نیاز به مقدار دارد.",
  "sale_rules.field_invalid_type": "نوع این مقدار با این قانون سازگار نیست.",
  "sale_rules.field_not_integer": "این مقدار باید عدد صحیح باشد.",
  "sale_rules.field_out_of_range": "این مقدار خارج از بازهٔ مجاز است.",
  "sale_rules.field_too_long": "این مقدار بیش از حد طولانی است.",
  "sale_rules.field_invalid_format": "قالب این مقدار نامعتبر است.",
  "sale_rules.field_invalid_option": "این گزینه جزو گزینه‌های موجود نیست.",
  "sale_rules.field_too_many_items": "تعداد موارد انتخاب‌شده بیش از حد مجاز است.",
  "sale_rules.field_duplicate_item": "یک مورد بیش از یک بار انتخاب شده است.",
  "sale_rules.reservation.title": "رزرو کالا",
  "sale_rules.reservation.description":
    "کالا چه مدت برای مشتری نگه داشته می‌شود پیش از آنکه به مجموعه بازگردد.",
  "sale_rules.reservation.enabled": "مشتری بتواند کالا را رزرو کند",
  "sale_rules.reservation.enabled_hint":
    "با خاموش‌کردن، دکمهٔ رزرو پنهان می‌شود؛ رزروهای فعلی تا انقضای خودشان معتبر می‌مانند.",
  "sale_rules.reservation.ttl_hours": "مدت نگهداری (ساعت)",
  "sale_rules.reservation.ttl_hours_hint":
    "هر رزرو زمان انقضای خودش را ثبت می‌کند، پس تغییر این مقدار رزروهای ثبت‌شده را جابه‌جا نمی‌کند.",
  "sale_rules.reservation.max_extension_hours": "بیشترین تمدید در هر بار (ساعت)",
  "sale_rules.reservation.max_extension_hours_hint":
    "بیشترین مدتی که اپراتور می‌تواند در یک نوبت به رزرو اضافه کند. سقف کل عمر رزرو در پایین، محدودیت اصلی است.",
  "sale_rules.reservation.max_lifetime_hours": "بیشترین عمر کل رزرو (ساعت)",
  "sale_rules.reservation.max_lifetime_hours_hint":
    "از لحظه‌ی ثبت رزرو شمرده می‌شود. رزروی که بی‌پایان تمدید شود، کالای تک‌نسخه را برای همیشه از دسترس بقیه خارج می‌کند.",
  "sale_rules.reservation.expiry_notice_hours":
    "اطلاع به دارنده‌ی رزرو، این مدت پیش از انقضا (ساعت)",
  "sale_rules.reservation.expiry_notice_hours_hint":
    "صفر یعنی این اطلاع‌رسانی خاموش است — فروشگاهی که نمی‌خواهد پیگیری کند، مجبور نیست.",
  "sale_rules.digital.title": "فروش دیجیتال",
  "sale_rules.digital.description": "شرایطی که فایل خریداری‌شده با آن تحویل داده می‌شود.",
  "sale_rules.digital.download_limit": "تعداد دانلود برای هر خرید",
  "sale_rules.digital.download_limit_hint":
    "خریدار چند بار می‌تواند فایل را بگیرد. کسی که دستگاهش را عوض می‌کند به چند بار نیاز دارد.",
  "sale_rules.digital.download_window_hours": "مهلت دانلود (ساعت)",
  "sale_rules.digital.download_window_hours_hint":
    "از زمان خرید حساب می‌شود. پس از آن پیوند کار نمی‌کند.",
  "sale_rules.digital.license_note": "یادداشت مجوز",
  "sale_rules.digital.license_note_hint": "همراه فایل به خریدار نشان داده می‌شود.",
  "sale_rules.digital.require_account": "فقط با حساب کاربری",
  "sale_rules.digital.require_account_hint": "مهمان نمی‌تواند برای فایلی که گم کرده برگردد.",
  "sale_rules.order_desk.title": "میز سفارش",
  "sale_rules.order_desk.description":
    "آنچه اپراتورِ ثبت سفارش دستی می‌تواند وارد کند: عمر پیش‌نویس، سقف مبلغ سطر آزاد، و اینکه تاریخ فروش تا کجا می‌تواند به عقب برود.",
  "sale_rules.order_desk.draft_ttl_hours": "انقضای پیش‌نویس پس از (ساعت)",
  "sale_rules.order_desk.draft_ttl_hours_hint":
    "پیش‌نویس، کالا را نگه می‌دارد. هر پیش‌نویس تاریخ انقضای خودش را ثبت می‌کند، پس تغییر این مقدار پیش‌نویس‌های باز را جابه‌جا نمی‌کند.",
  "sale_rules.order_desk.free_line_max_unit_cents": "سقف مبلغ یک سطر آزاد",
  "sale_rules.order_desk.free_line_max_unit_cents_hint":
    "بالاتر از این مقدار، دسترسی جداگانه لازم است و این عبور روی همان سطر ثبت می‌شود. سخاوتمندانه تنظیمش کنید — سقفی که هر اپراتور ناچار به عبور از آن است، سقف نیست.",
  "sale_rules.order_desk.free_line_max_total_cents": "سقف مجموع سطرهای آزاد یک سفارش",
  "sale_rules.order_desk.free_line_max_total_cents_hint":
    "همان قاعده در سطح کل سفارش، تا مبلغی بزرگ با تقسیم به سطرهای کوچک از سقف عبور نکند.",
  "sale_rules.order_desk.backdate_max_days": "حداکثر عقب‌بردن تاریخ فروش (روز)",
  "sale_rules.order_desk.backdate_max_days_hint":
    "فروشی که جمعه توافق شده و دوشنبه ثبت می‌شود، متعلق به جمعه است. برای خاموش‌کردن کامل این قابلیت، صفر بگذارید.",
  "sale_rules.currencies.title": "ارزهای فروشگاه",
  "sale_rules.currencies.description":
    "این فروشگاه با چه ارزی قیمت‌گذاری می‌کند و چه ارزهایی را می‌تواند نمایش دهد.",
  "sale_rules.currencies.pricing_enabled": "این فروشگاه قیمت دارد",
  "sale_rules.currencies.pricing_enabled_hint":
    "برای کاتالوگی که دیده می‌شود ولی فروخته نمی‌شود خاموش کنید — قیمت‌ها از خروجی عمومی حذف می‌شوند.",
  "sale_rules.currencies.main": "ارز قیمت‌گذاری",
  "sale_rules.currencies.main_hint":
    "قیمت‌ها با این ارز ثبت و دریافت می‌شوند. خالی بگذارید تا ارز پیش‌فرض سامانه استفاده شود.",
  "sale_rules.currencies.display": "ارزهای نمایشی",
  "sale_rules.currencies.display_hint":
    "به‌صورت تبدیل تقریبی کنار قیمت نشان داده می‌شود؛ هرگز مبنای دریافت وجه نیست.",
  "sale_rules.currencies.display_mode": "نمایش قیمت‌ها",
  "sale_rules.currencies.display_mode_incl": "با احتساب مالیات",
  "sale_rules.currencies.display_mode_excl": "بدون مالیات",
  "sale_rules.currencies.display_mode_both": "هر دو",
  "sale_rules.tax.title": "قوانین مالیاتی",
  "sale_rules.tax.description":
    "نسبت این فروشگاه با مالیات. خودِ درصدها در نرخ‌های تاریخ‌دار و بر اساس مقصد تعریف می‌شوند.",
  "sale_rules.tax.behavior": "قیمت‌ها",
  "sale_rules.tax.behavior_hint":
    "این تعیین می‌کند قیمت ذخیره‌شده چه معنایی دارد — تغییرش همهٔ جمع‌های نمایشی را عوض می‌کند.",
  "sale_rules.tax.behavior_none": "بدون مالیات",
  "sale_rules.tax.behavior_inclusive": "شامل مالیات هستند",
  "sale_rules.tax.behavior_exclusive": "مالیات در پرداخت اضافه می‌شود",
  "sale_rules.tax.default_class": "کلاس مالیاتی پیش‌فرض",
  "sale_rules.tax.default_class_hint": "برای هر محصولی که کلاس خودش را تعیین نکرده باشد.",
  "sale_rules.tax.address_basis": "مالیات بر اساس",
  "sale_rules.tax.address_basis_hint":
    "مقصد پیش‌فرض اتحادیهٔ اروپاست؛ مبدأ برای فروشگاه صرفاً داخلی زیر آستانه مناسب است.",
  "sale_rules.tax.basis_destination": "مقصد ارسال",
  "sale_rules.tax.basis_origin": "محل فروش ما",
  "sale_rules.tax.basis_billing": "نشانی صورت‌حساب",
  "sale_rules.tax.shipping_basis": "مالیات هزینهٔ حمل",
  "sale_rules.tax.shipping_basis_hint": "با خودِ هزینهٔ ارسال چگونه رفتار شود.",
  "sale_rules.tax.shipping_proportional": "به‌تناسب اقلام",
  "sale_rules.tax.shipping_highest": "با بالاترین نرخ اقلام",
  "sale_rules.tax.shipping_own_class": "با کلاس خودش",
  "sale_rules.tax.shipping_none": "بدون مالیات",
  "sale_rules.tax.rounding": "گرد کردن",
  "sale_rules.tax.rounding_hint": "گردکردن هر سطر یا یک‌بار روی کل سفارش می‌تواند یک سنت فرق کند.",
  "sale_rules.tax.rounding_per_line": "هر سطر",
  "sale_rules.tax.rounding_per_order": "کل سفارش",
  "sale_rules.tax.discount_treatment": "تخفیف اعمال می‌شود",
  "sale_rules.tax.discount_treatment_hint": "اینکه تخفیف مبلغ مشمول مالیات را کم کند یا نه.",
  "sale_rules.tax.discount_before": "پیش از مالیات",
  "sale_rules.tax.discount_after": "پس از مالیات",
  "sale_rules.tax.exempt_terms": "دسته‌های معاف از مالیات",
  "sale_rules.tax.exempt_terms_hint":
    "اقلام این دسته‌ها در مبلغ خالص می‌آیند ولی مالیات نمی‌خورند.",
  "sale_rules.tax.basis_shipping": "فقط نشانی ارسال",
  "sale_rules.tax.origin_country": "محل فروش ما",
  "sale_rules.tax.origin_country_hint":
    "کد دوحرفی کشور محل استقرار شما. اگر خالی بماند همهٔ فروش‌ها داخلی حساب می‌شوند و هیچ فروشی با نرخ صفر (صادرات یا مالیات معکوس) ثبت نمی‌شود.",
  "sale_rules.tax.digital_evidence": "برای فایل و خدمات، محل مشتری",
  "sale_rules.tax.digital_evidence_hint":
    "دانلود نشانی تحویل ندارد، پس کشور مشتری از روی شواهد نتیجه‌گیری می‌شود.",
  "sale_rules.tax.ip_country_header": "هدر درخواست که کشور بازدیدکننده را می‌آورد",
  "sale_rules.tax.ip_country_header_hint":
    "هدری که CDN یا پروکسی شما با کد دوحرفی کشور بازدیدکننده پر می‌کند (در Cloudflare: ‏CF-IPCountry). شاهد دوم برای فایل‌ها و خدمات است. اگر چیزی جلوی سایت این هدر را نمی‌گذارد، خالی بگذارید.",
  "sale_rules.tax.evidence_two_matching": "جایی که دو شاهد با هم بخوانند",
  "sale_rules.tax.evidence_prefer_billing": "همان نشانی صورت‌حساب",
  "sale_rules.tax.reverse_charge": "مالیات معکوس برای مشتریان تجاری خارجی",
  "sale_rules.tax.reverse_charge_hint":
    "برای کسب‌وکاری در کشور عضو دیگر که شماره مالیاتی‌اش تأیید شده، مالیات گرفته نمی‌شود. شمارهٔ تأییدنشده همیشه مالیات می‌خورد.",
  "sale_rules.tax.export_zero_rated": "صادرات بدون مالیات",
  "sale_rules.tax.export_zero_rated_hint":
    "فروشی که از منطقهٔ مالیاتی خارج می‌شود نرخ صفر می‌گیرد؛ عوارض ورود با خریدار است.",
  "sale_rules.tax.micro_business": "زیر آستانهٔ فروش برون‌مرزی هستیم",
  "sale_rules.tax.micro_business_hint":
    "فروشندگان کوچک به‌جای نرخ کشور مشتری، نرخ کشور خودشان را اعمال می‌کنند. در اتحادیهٔ اروپا این فقط زیر ۱۰٬۰۰۰ یورو فروش برون‌مرزی سالانه به مصرف‌کننده مجاز است؛ بالاتر از آن خاموش بماند تا مالیات فایل‌ها و خدمات در کشور مشتری حساب شود.",
  "sale_rules.tax.zero_rated_keeps_gross": "وقتی مالیات گرفته نمی‌شود، قیمت ثابت بماند",
  "sale_rules.tax.zero_rated_keeps_gross_hint":
    "به‌صورت پیش‌فرض خاموش: با قیمت‌های شامل مالیات، فروش با نرخ صفر باید برای خریدار ارزان‌تر تمام شود، نه اینکه مالیات پرداخت‌نشده به جیب فروشگاه برود.",
  // فروش‌های ویژه (T29.11)
  "sale_rules.campaigns.title": "فروش‌های ویژه",
  "sale_rules.campaigns.description": "تخفیف‌های زمان‌بندی‌شده که خودشان اعمال می‌شوند — بدون کد.",
  "sale_rules.campaigns.enabled": "اجرای فروش ویژه",
  "sale_rules.campaigns.enabled_hint": "با خاموش‌بودن این گزینه، هیچ کمپینی روی قیمت اثر ندارد.",
  "sale_rules.campaigns.stackable_default": "ترکیب‌شدن فروش‌ها به‌صورت پیش‌فرض",
  "sale_rules.campaigns.stackable_default_hint":
    "خاموش امن‌تر است: دو فروش هم‌پوشان وگرنه روی هم ضرب می‌شوند.",
  "sale_rules.campaigns.max_discount": "بیشترین تخفیف فروش‌های یک محصول",
  "sale_rules.campaigns.max_discount_hint":
    "درصدی بالاتر از این ذخیره نمی‌شود، و فروش‌هایی که با هم جمع می‌شوند روی هم بیشتر از این کم نمی‌کنند. یک فروش تنها با قیمت ثابت می‌تواند پایین‌تر برود.",
  // کدهای تخفیف (T29.12)
  "sale_rules.coupons.title": "کدهای تخفیف",
  "sale_rules.coupons.description":
    "کدهایی که مشتری وارد می‌کند. هر سبد چند کد می‌تواند داشته باشد و چگونه با هم جمع می‌شوند.",
  "sale_rules.coupons.max_per_cart": "تعداد کد در هر سبد",
  "sale_rules.coupons.max_per_cart_hint":
    "صفر یعنی کد تخفیف غیرفعال است. بیش از یک، کدها روی هم اعمال می‌شوند: هر کد از باقی‌ماندهٔ کد قبلی سهم می‌برد.",
  // تنظیمات عمومی (T29.16)
  "sale_rules.general.title": "عمومی",
  "sale_rules.general.description": "پایه‌های سراسری فروشگاه: ریشهٔ دسته‌ها و هشدار موجودی.",
  "sale_rules.general.root_category": "دستهٔ ریشه",
  "sale_rules.general.root_category_hint":
    "دسته‌ای که دسته‌های این فروشگاه زیر آن قرار می‌گیرند. خالی یعنی کل درخت.",
  "sale_rules.general.availability_alert": "هشدار هنگام تغییر موجودی",
  "sale_rules.general.availability_alert_hint":
    "هنگام رزرو یا فروش یک کالا به بخش عملیات اطلاع بده.",
  // کدهای کالا (T29.16)
  "sale_rules.product_code.title": "کدهای محصول",
  "sale_rules.product_code.description":
    "اینکه برای کالای تازه کد به‌صورت خودکار ساخته شود یا نه، و پیشوند آن.",
  "sale_rules.product_code.auto_generate": "ساخت خودکار کد",
  "sale_rules.product_code.auto_generate_hint":
    "خاموش کد را به عهدهٔ شما می‌گذارد. روشن، هنگام ایجاد و در نبود کد، کدی یکتا می‌سازد.",
  "sale_rules.product_code.prefix": "پیشوند کد",
  "sale_rules.product_code.prefix_hint":
    "به ابتدای هر کد ساخته‌شده افزوده می‌شود؛ مثلاً «ACME» یعنی «ACME-7Q3K9F». فقط حروف بزرگ، رقم و خط تیره.",
  // کنترل موجودی (T29.16)
  "sale_rules.inventory.title": "کنترل موجودی",
  "sale_rules.inventory.description": "اینکه موجودی رصد شود و اینکه هر کالا یکتا باشد.",
  "sale_rules.inventory.transitions_enabled": "رصد موجودی",
  "sale_rules.inventory.transitions_enabled_hint":
    "خاموش، دیگر کالایی نگه نمی‌دارد — چیزی از موجود به رزرو یا فروخته‌شده نمی‌رود.",
  "sale_rules.inventory.one_of_one": "هر کالا یکتاست",
  "sale_rules.inventory.one_of_one_hint": "کالای فروخته‌شده هرگز دوباره فروخته نمی‌شود.",
  // مراحل پردازش سفارش (T29.16)
  "sale_rules.fulfillment.title": "پردازش سفارش",
  "sale_rules.fulfillment.description":
    "اینکه این فروشگاه چه گردش‌کار سفارشی دارد و محدودیت‌های زمانی آن.",
  "sale_rules.fulfillment.workflow": "گردش‌کار سفارش",
  "sale_rules.fulfillment.workflow_hint": "خالی، از گردش‌کار پیش‌فرض سامانه استفاده می‌کند.",
  "sale_rules.fulfillment.finalize_limit_hours": "نهایی‌سازی ظرف (ساعت)",
  "sale_rules.fulfillment.finalize_limit_hours_hint": "صفر یعنی بدون محدودیت.",
  "sale_rules.fulfillment.auto_cancel_hours": "لغو خودکار سفارش پرداخت‌نشده پس از (ساعت)",
  "sale_rules.fulfillment.auto_cancel_hours_hint": "صفر یعنی هرگز لغو خودکار نشود.",
  // پرداخت سفارش (T29.16)
  "sale_rules.payment.title": "پرداخت",
  "sale_rules.payment.description": "گزینه‌های پرداختی که مشتری می‌بیند و مهلت پرداخت مجدد.",
  "sale_rules.payment.methods": "روش‌های پرداخت نمایش‌داده‌شده",
  "sale_rules.payment.methods_hint": "اینکه تسویه چه گزینه‌هایی پیشنهاد دهد.",
  "sale_rules.payment.method_card": "کارت",
  "sale_rules.payment.method_bank_transfer": "کارت‌به‌کارت / حواله",
  "sale_rules.payment.method_cash_on_delivery": "پرداخت در محل",
  "sale_rules.payment.repay_limit_minutes": "مهلت پرداخت مجدد (دقیقه)",
  "sale_rules.payment.repay_limit_minutes_hint":
    "سفارش پرداخت‌نشده چه مدت برای تلاش دوم باز می‌ماند.",
  // روش‌های حمل (T29.16)
  "sale_rules.shipping.title": "روش‌های حمل",
  "sale_rules.shipping.description":
    "اینکه این فروشگاه ارسال دارد یا نه، چه روش‌هایی مجاز است و قاعدهٔ ارسال رایگان.",
  "sale_rules.shipping.active": "ارسال فعال است",
  "sale_rules.shipping.active_hint":
    "خاموش، همهٔ گزینه‌های ارسال را حذف و تسویه با روش ارسال را رد می‌کند.",
  "sale_rules.shipping.allowed_methods": "روش‌های مجاز",
  "sale_rules.shipping.allowed_methods_hint": "خالی یعنی هر روش فعال مجاز است.",
  "sale_rules.shipping.free_threshold_basis": "مبنای آستانهٔ ارسال رایگان",
  "sale_rules.shipping.free_threshold_basis_hint":
    "اینکه مبلغ «ارسال رایگان از» با جمع سبد پیش از کدهای تخفیف سنجیده شود یا پس از آن.",
  "sale_rules.shipping.free_threshold_before_discount": "جمع سبد پیش از تخفیف",
  "sale_rules.shipping.free_threshold_after_discount": "جمع سبد پس از تخفیف",
  // مربوط به مشتری (T29.16)
  "sale_rules.customer.title": "مشتری",
  "sale_rules.customer.description": "اینکه چه کسی می‌تواند تسویه کند و چه چیزی باید بدهد.",
  "sale_rules.customer.allow_guest_checkout": "اجازهٔ تسویهٔ مهمان",
  "sale_rules.customer.allow_guest_checkout_hint": "خاموش، برای ثبت سفارش حساب کاربری لازم می‌کند.",
  "sale_rules.customer.required_fields": "اطلاعات الزامی",
  "sale_rules.customer.required_fields_hint": "فیلدهایی که مشتری باید پیش از ثبت سفارش پر کند.",
  "sale_rules.customer.field_first_name": "نام",
  "sale_rules.customer.field_last_name": "نام خانوادگی",
  "sale_rules.customer.field_company": "شرکت",
  "sale_rules.customer.field_phone": "تلفن",
  "sale_rules.customer.default_group": "گروه مشتری پیش‌فرض",
  "sale_rules.customer.default_group_hint":
    "لیست قیمتی که خریدار بدون گروه می‌بیند. خالی یعنی خرده‌فروشی.",
  // فاکتور (T29.16)
  "sale_rules.invoice.title": "فاکتور",
  "sale_rules.invoice.description": "اینکه فاکتور صادر شود یا نه، پیشوند شماره و یادداشت قانونی.",
  "sale_rules.invoice.enabled": "صدور فاکتور",
  "sale_rules.invoice.enabled_hint": "خاموش، سفارش را بدون ساختن فاکتور ثبت می‌کند.",
  "sale_rules.invoice.number_prefix": "پیشوند شماره",
  "sale_rules.invoice.number_prefix_hint":
    "به ابتدای هر شمارهٔ فاکتور افزوده می‌شود. فقط حروف بزرگ، رقم و خط تیره.",
  "sale_rules.invoice.legal_note": "یادداشت قانونی",
  "sale_rules.invoice.legal_note_hint":
    "متن آزادی که روی هر فاکتور چاپ می‌شود — جای عبارت‌های مالیات معکوس یا صادرات.",
  // کیف پول مشتری (T29.17)
  "sale_rules.wallet.title": "کیف پول مشتری",
  "sale_rules.wallet.description": "اعتبار فروشگاهی: پرداخت با آن، بازگشت به آن، و کش‌بک.",
  "sale_rules.wallet.usable_at_checkout": "اجازهٔ پرداخت با کیف پول",
  "sale_rules.wallet.usable_at_checkout_hint":
    "خاموش، کیف پول را فقط مقصد بازپرداخت نگه می‌دارد — بدون خرج در تسویه.",
  "sale_rules.wallet.refundable": "بازپرداخت به کیف پول",
  "sale_rules.wallet.refundable_hint": "بازپرداخت به‌جای کارت، به‌صورت اعتبار فروشگاهی داده شود.",
  "sale_rules.wallet.cashback_enabled": "پرداخت کش‌بک",
  "sale_rules.wallet.cashback_enabled_hint": "بخشی از سفارش به کیف پول خریدار برگردانده شود.",
  "sale_rules.wallet.cashback_percent": "نرخ کش‌بک",
  "sale_rules.wallet.cashback_percent_hint": "درصدی از مبلغ خالص پرداختی، یک‌بار به‌ازای هر سفارش.",
  "sale_rules.wallet.cashback_state": "پرداخت هنگامی که سفارش",
  "sale_rules.wallet.cashback_state_hint":
    "وضعیت گردش‌کاری که کش‌بک را فعال می‌کند — معمولاً پس از تحویل.",
  "sale_rules.wallet.conversion_fee_percent": "کارمزد تبدیل ارز",
  "sale_rules.wallet.conversion_fee_percent_hint":
    "درصدی که هنگام تبدیل بین کیف پول‌های مشتری با ارزهای مختلف دریافت می‌شود. صفر = رایگان.",
};
