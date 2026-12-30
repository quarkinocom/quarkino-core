/** Persian catalog — shipping zones / methods / rates (M27 T27.8 batch C; M29 T29.21). */
export const faShipping: Readonly<Record<string, string>> = {
  "shipping.zone_not_found": "منطقهٔ ارسال پیدا نشد.",
  "shipping.method_not_found": "روش ارسال پیدا نشد.",
  "shipping.rate_not_found": "نرخ ارسال پیدا نشد.",
  "shipping.rate_exists": "نرخی برای آن روش و منطقه از قبل وجود دارد.",
  "shipping.zone_key_exists": "منطقهٔ ارسالی با این نامک از قبل وجود دارد.",
  "shipping.method_key_exists": "روش ارسالی با این نامک از قبل وجود دارد.",
  "shipping.tax_class_not_found":
    "این کلاس مالیاتی وجود ندارد. برای استفاده از کلاس پیش‌فرض سفارش، خالی بگذارید.",
  "shipping.form_not_found":
    "این فرم قابل استفاده برای سامانه نیست. روش ارسال را کل سامانه ارائه می‌کند، پس فقط می‌تواند از فرمی بپرسد که متعلق به خود سامانه باشد، نه متعلق به یک سازمان. اگر این روش پرسشی هنگام تحویل ندارد، خالی بگذارید.",
  "shipping.media_asset_not_found":
    "این تصویر قابل استفاده برای سامانه نیست. روش ارسال را کل سامانه ارائه می‌کند، پس فقط می‌تواند تصویری را نشان دهد که متعلق به خود سامانه باشد.",
  "shipping.zone_matches_nothing":
    "هر منطقه دست‌کم به یک معیار تطبیق نیاز دارد: کشور، استان، الگوی کدپستی، مکان‌های نام‌برده یا اتحادیهٔ گمرکی. منطقه‌ای بدون هیچ‌کدام هرگز پیشنهاد نمی‌شود.",
  "shipping.rate_currency_unknown":
    "این ارز جزو ارزهای فروشگاه نیست. ابتدا آن را در بخش ارزها اضافه کنید یا نرخ را با یکی از ارزهای موجود وارد کنید.",
  "shipping.rate_currency_unconvertible":
    "نرخ تبدیلی از این ارز به ارز پیش‌فرض فروشگاه وجود ندارد و این نرخ درست محاسبه نمی‌شود. برای این جفت ارز نرخ تبدیل ثبت کنید یا نرخ ارسال را با ارز پیش‌فرض وارد کنید.",
  "shipping.rules_invalid": "یک یا چند قانون ارسال نامعتبر است.",
  // قوانین ارسال در سطح فروشگاه (T29.16).
  "shipping.inactive": "این فروشگاه در حال حاضر سفارشی ارسال نمی‌کند.",
  "shipping.method_not_allowed": "این روش ارسال برای این فروشگاه در دسترس نیست.",
  // بازه‌ها و اسلات‌های تحویل (T29.22).
  "shipping.window_invalid": "تنظیمات بازهٔ تحویل نامعتبر است.",
  "shipping.slot_invalid": "تنظیمات اسلات تحویل نامعتبر است.",
  // What is wrong with one field of a rule, a window or a slot (#96, F-636).
  "shipping.rules_not_a_list": "قاعده‌ها باید یک فهرست باشند.",
  "shipping.rule_malformed": "قاعدهٔ {place} نوع ندارد. یکی را انتخاب کنید یا قاعده را بردارید.",
  "shipping.rule_type_unknown": "قاعدهٔ {place}: نوع «{type}» وجود ندارد.",
  "shipping.rule_config_malformed":
    "قاعدهٔ {place} («{type}»): تنظیماتش خوانده نمی‌شود. آن را بردارید و دوباره اضافه کنید.",
  "shipping.rule_field_required": "قاعدهٔ {place} («{type}»): {field} لازم است.",
  "shipping.rule_one_of_required": "قاعدهٔ {place} («{type}»): یکی از {first} یا {second} لازم است.",
  "shipping.rule_tiers_required": "قاعدهٔ {place} («{type}»): دست‌کم یک پله با هزینه‌اش اضافه کنید.",
  "shipping.rule_positive_integer":
    "قاعدهٔ {place} («{type}»): {field} باید عددی صحیح و بزرگ‌تر از صفر باشد.",
  "shipping.rule_field_unknown": "قاعدهٔ {place} («{type}»): تنظیمی به نام {field} ندارد.",
  "shipping.rule_field_not_whole":
    "قاعدهٔ {place} («{type}»): {field} باید عددی صحیح و صفر یا بیشتر باشد.",
  "shipping.rule_config_invalid": "قاعدهٔ {place} («{type}»): {reason}",
  "shipping.window_lead_days": "باید تعداد روز به‌صورت عدد صحیح و صفر یا بیشتر باشد.",
  "shipping.window_max_advance_days": "باید تعداد روز به‌صورت عدد صحیح و یک یا بیشتر باشد.",
  "shipping.window_never_opens":
    "هیچ روزی قابل انتخاب نمی‌شود: مهلت آماده‌سازی از {maxAdvanceDays} روزی که رزرو باز است بیشتر است.",
  "shipping.window_weekdays": "روزهای هفته عددی از ۰ (یکشنبه) تا ۶ (شنبه) هستند.",
  "shipping.window_holidays": "هر روز تعطیل باید یک تاریخ واقعی به شکل yyyy-mm-dd باشد.",
  "shipping.window_timezone": "این منطقهٔ زمانی شناخته‌شده نیست.",
  "shipping.time_malformed": "باید ساعتی به شکل HH:MM در قالب ۲۴ ساعته باشد.",
  "shipping.slot_ends_before_start": "پایان باید بعد از شروع باشد.",
  "shipping.slot_weekdays":
    "باید فهرستی از روزهای متفاوت، از ۱ (دوشنبه) تا ۷ (یکشنبه) باشد. فهرست خالی یعنی هر روز.",
  "shipping.slot_capacity": "باید عددی صحیح و یک یا بیشتر باشد.",
  "shipping.method_booked":
    "برای بازه‌های این روش سفارش ثبت شده است. به‌جای حذف، روش را غیرفعال کنید.",
  "shipping.slot_booked":
    "برای این بازه سفارش ثبت شده است. برای توقف ثبت تازه، آن را غیرفعال کنید.",
  "shipping.slot_not_found": "اسلات تحویل پیدا نشد.",
  // شرکت‌های حمل، مرسوله‌ها و رهگیری (T29.23).
  "shipping.carrier_unavailable": "هیچ شرکت حملی برای این روش در دسترس نیست.",
  "shipping.carrier_not_found": "شرکت حمل پیدا نشد.",
  "shipping.carrier_key_exists": "یک شرکت حمل با این کلید از قبل وجود دارد.",
  "shipping.carrier_provider_unknown": "آن ارائه‌دهندهٔ حمل ثبت نشده است.",
  "shipping.unavailable": "این روش ارسال برای سفارش شما در دسترس نیست.",
  "shipping.no_rate": "برای این مقصد نرخی تنظیم نشده است.",
  // هزینه‌ای به ارزی که نرخ تبدیلی به ارز سفارش ندارد (#1087).
  "shipping.rate_not_convertible": "هزینهٔ این روش به {currency} تعیین شده و فعلاً قابل تبدیل نیست.",
  "shipping.unknown_rule": "این روش قانون ناشناخته‌ای دارد و قابل محاسبه نیست.",
  "shipping.member_free": "ارسال رایگان، همراه با عضویت شما.",
  "shipping.gate_destination": "این روش به مقصد شما ارسال نمی‌کند.",
  "shipping.gate_weight_min": "سفارش شما برای این روش سبک‌تر از حد مجاز است.",
  "shipping.gate_weight_max": "سفارش شما برای این روش سنگین‌تر از حد مجاز است.",
  "shipping.gate_dimension": "یکی از اقلام برای این روش بزرگ‌تر از حد مجاز است.",
  "shipping.gate_value_min": "ارزش سفارش شما کمتر از حداقل این روش است.",
  "shipping.gate_value_max": "ارزش سفارش شما بیشتر از حداکثر این روش است.",
  "shipping.gate_items_min": "تعداد اقلام سفارش برای این روش کمتر از حد مجاز است.",
  "shipping.gate_items_max": "تعداد اقلام سفارش برای این روش بیشتر از حد مجاز است.",
  "shipping.gate_category": "دستهٔ یکی از اقلام مشمول این روش نیست.",
  "shipping.gate_product_kind": "این روش یکی از اقلام شما را حمل نمی‌کند.",
  "shipping.gate_customer_group": "این روش برای حساب شما در دسترس نیست.",
};
