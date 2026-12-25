/** Persian catalog — coupons: admin, apply, and engine/gate rejection reasons (M27 T27.8 batch C). */
export const faCoupon: Readonly<Record<string, string>> = {
  // ── admin / apply ────────────────────────────────────────────────────────
  "coupon.not_found": "کد تخفیف پیدا نشد.",
  "coupon.not_on_order": "این سفارش کد {code} را ندارد.",
  "coupon.release_share_unknown":
    "این سفارش چند کد تخفیف دارد و سهم {code} به‌تنهایی ثبت نشده است، بنابراین نمی‌توان آن را جداگانه آزاد کرد.",
  "coupon.release_not_a_redemption":
    "این یک پیش‌نویس است؛ کد آن هرگز استفاده نشده — آن را از خود پیش‌نویس بردارید.",
  "coupon.code_exists": "کد تخفیفی با این کد از قبل وجود دارد.",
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
  "coupon.rulebook_not_found": "دفترچه قوانین کد تخفیف پیدا نشد.",
  "coupon.rulebook_version_immutable":
    "نسخه {version} منتشر شده و قابل تغییر نیست. نسخه جدیدی منتشر کنید.",
  // What is wrong with one rule, shown at its setting (#222): the English sentences the
  // refusal has always used, not yet translated.
  "coupon.rules_not_a_list": "`rules` باید فهرست باشد.",
  "coupon.rule_malformed": "rules[{index}] باید شیئی با یک `type` متنی باشد.",
  "coupon.rule_type_unknown": "rules[{index}]: نوع «{type}» شناخته نیست.",
  "coupon.rule_config_malformed": "rules[{index}].config باید یک شیء باشد.",
  "coupon.rule_config_invalid": "{reason}",
  "coupon.rule_setting_required": "{field} لازم است.",
  "coupon.rule_setting_unknown":
    "کلید «{field}» شناخته نیست. این قانون این‌ها را می‌گیرد: {known}.",
  "coupon.rule_takes_no_settings": "کلید «{field}» شناخته نیست: این قانون تنظیماتی نمی‌گیرد.",
  "coupon.rule_setting_one_of": "{field} باید یکی از این‌ها باشد: {options}.",
  "coupon.rule_setting_text": "{field} باید متنی غیرخالی باشد.",
  "coupon.rule_setting_text_list": "{field} باید فهرستی غیرخالی از متن‌ها باشد.",
  "coupon.rule_setting_rows": "{field} باید فهرستی غیرخالی از شیءها باشد.",
  "coupon.rule_setting_whole": "{field} باید عدد صحیح باشد.",
  "coupon.rule_setting_whole_at_least": "{field} باید عدد صحیحِ دست‌کم {min} باشد.",
  "coupon.rule_setting_whole_between": "{field} باید عدد صحیحی بین {min} و {max} باشد.",
  "coupon.rule_setting_date": "{field} باید تاریخی به قالب ISO باشد.",
  "coupon.rule_scope_empty": "دست‌کم یک فهرست شامل یا مستثنا را نام ببرید.",
  "coupon.rule_window_inverted": "پایان بازه باید بعد از شروع آن باشد.",
  "coupon.rule_limit_empty":
    "maxTotal یا maxPerCustomer یا هر دو را بدهید؛ USAGE_LIMIT بدون هیچ‌کدام سقفی نمی‌گذارد.",
  "coupon.rule_currency_empty": "یک ارز، یا فهرستی در `in`، را نام ببرید.",
  "coupon.rule_group_empty": "فهرستی از گروه‌ها در `in` یا `notIn` را نام ببرید.",
  "coupon.rule_country_empty": "فهرستی از کشورها در `in` یا `notIn` را نام ببرید.",
  "coupon.rule_tier_empty": "{field} باید درصد یا مبلغی به سنت را نام ببرد.",
  "coupon.rule_gift_not_added":
    "هدیه خودبه‌خود به سفارش اضافه نمی‌شود؛ برای کالای رایگان از BUY_X_GET_Y با ۱۰۰٪ تخفیف استفاده کنید.",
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
  "coupon.rule_type.MIN_TOTAL": "حداقل مبلغ سبد",
  "coupon.rule_type.MIN_TOTAL.description": "جمع جزء سبد باید به این مبلغ، به ارز سفارش، برسد.",
  "coupon.rule_type.MIN_ITEMS": "حداقل تعداد کالا",
  "coupon.rule_type.MIN_ITEMS.description": "سبد باید دست‌کم این تعداد قطعه داشته باشد.",
  "coupon.rule_type.SCOPE": "دامنهٔ اعمال",
  "coupon.rule_type.SCOPE.description":
    "محدود می‌کند کد به چه چیزی اعمال شود. فهرست‌ها شناسهٔ ورودی نوع‌های محتوای `product`، `collection` و `brand` را نگه می‌دارند؛ برند شناسهٔ ورودی برند است، نه نام آن. فقط ردیف‌های مطابق تخفیف می‌گیرند و اگر هیچ‌کدام مطابق نباشد کد رد می‌شود.",
  "coupon.rule_type.WINDOW": "بازهٔ زمانی",
  "coupon.rule_type.WINDOW.description": "کد فقط میان دو زمان کار می‌کند.",
  "coupon.rule_type.USAGE_LIMIT": "سقف استفاده",
  "coupon.rule_type.USAGE_LIMIT.description":
    "تعداد دفعات استفاده از کد را، در کل یا برای هر مشتری، محدود می‌کند.",
  "coupon.rule_type.AUDIENCE": "مخاطبان",
  "coupon.rule_type.AUDIENCE.description":
    "فقط خریدارانی که در مخاطبان پیشنهاد هستند؛ نمای ذخیره‌شده‌ای که هنگام انتشار منجمد شد.",
  "coupon.rule_type.FIRST_ORDER": "نخستین سفارش",
  "coupon.rule_type.FIRST_ORDER.description": "فقط مشتری واردشده‌ای که سفارش قبلی ندارد.",
  "coupon.rule_type.NEW_CUSTOMER": "مشتری جدید",
  "coupon.rule_type.NEW_CUSTOMER.description": "فقط مشتری واردشده‌ای که سفارش قبلی ندارد.",
  "coupon.rule_type.CUSTOMER_ALLOWLIST": "مشتریان مشخص",
  "coupon.rule_type.CUSTOMER_ALLOWLIST.description": "فقط مشتریان فهرست‌شده، با شناسهٔ کاربر.",
  "coupon.rule_type.VIP_ONLY": "فقط مشتریان ویژه",
  "coupon.rule_type.VIP_ONLY.description":
    "فقط مشتریان ویژه، یا اگر برچسبی ذکر شده، مشتریانی که آن را دارند.",
  "coupon.rule_type.ONE_PER_CUSTOMER": "یک بار برای هر مشتری",
  "coupon.rule_type.ONE_PER_CUSTOMER.description":
    "هر مشتری فقط یک بار می‌تواند از کد استفاده کند.",
  "coupon.rule_type.CURRENCY": "ارز",
  "coupon.rule_type.CURRENCY.description": "فقط سبدهایی که به ارزهای فهرست‌شده قیمت‌گذاری شده‌اند.",
  "coupon.rule_type.CUSTOMER_GROUP": "گروه مشتری",
  "coupon.rule_type.CUSTOMER_GROUP.description":
    "فقط مشتریان گروه‌های فهرست‌شده، یا خارج از گروه‌های مستثنا.",
  "coupon.rule_type.SHIP_TO_DIVISION": "ارسال به مکان‌ها",
  "coupon.rule_type.SHIP_TO_DIVISION.description":
    "فقط سفارش‌هایی که به مکان‌های فهرست‌شده یا مکان‌های داخل آن‌ها ارسال می‌شوند.",
  "coupon.rule_type.COUNTRY": "کشور",
  "coupon.rule_type.COUNTRY.description":
    "فقط سفارش‌هایی که به کشورهای فهرست‌شده ارسال می‌شوند، یا نه به کشورهای مستثنا.",
  "coupon.rule_type.PERCENTAGE": "درصد تخفیف",
  "coupon.rule_type.PERCENTAGE.description": "درصدی از ردیف‌های مشمول را کم می‌کند.",
  "coupon.rule_type.FIXED": "مبلغ ثابت تخفیف",
  "coupon.rule_type.FIXED.description": "مبلغی ثابت، به ارز سفارش، از سفارش کم می‌کند.",
  "coupon.rule_type.CAP": "سقف تخفیف",
  "coupon.rule_type.CAP.description": "کل تخفیف را به مبلغی، به ارز سفارش، محدود می‌کند.",
  "coupon.rule_type.FREE_SHIPPING": "ارسال رایگان",
  "coupon.rule_type.FREE_SHIPPING.description":
    "هزینهٔ ارسال را حذف می‌کند. هم تسویه‌حساب و هم میز سفارش آن را روی سفارش اعمال می‌کنند و خریدار هزینهٔ ارسال نمی‌پردازد.",
  "coupon.rule_type.TIERED": "تخفیف پلکانی",
  "coupon.rule_type.TIERED.description":
    "بالاترین پله‌ای که جمع سبد به آن می‌رسد درصد یا مبلغ ثابت خود را می‌دهد.",
  "coupon.rule_type.BUY_X_GET_Y": "بخر X، Y بگیر",
  "coupon.rule_type.BUY_X_GET_Y.description":
    "ارزان‌ترین قطعه‌ها را تخفیف می‌دهد: در هر گروه کامل از خرید به‌علاوهٔ دریافت، ارزان‌ترین قطعه‌های دریافتی.",
  "coupon.rule_type.GIFT_WITH_PURCHASE": "هدیه همراه خرید",
  "coupon.rule_type.GIFT_WITH_PURCHASE.description":
    "برای کدهایی که از قبل دارند نگه داشته شده: هدیه خودبه‌خود به سفارش افزوده نمی‌شود و ازاین‌رو مورد جدید رد می‌شود. برای کالای رایگان از «بخر X، Y بگیر» با ۱۰۰٪ تخفیف استفاده کنید.",
  "coupon.rule_setting.MIN_TOTAL.cents": "حداقل جمع جزء",
  "coupon.rule_setting.MIN_ITEMS.count": "حداقل تعداد قطعه",
  "coupon.rule_setting.SCOPE.includeProducts": "فقط این محصولات",
  "coupon.rule_setting.SCOPE.includeCollections": "فقط این مجموعه‌ها",
  "coupon.rule_setting.SCOPE.includeBrands": "فقط این برندها (شناسهٔ ورودی)",
  "coupon.rule_setting.SCOPE.excludeProducts": "به‌جز این محصولات",
  "coupon.rule_setting.SCOPE.excludeCollections": "به‌جز این مجموعه‌ها",
  "coupon.rule_setting.SCOPE.excludeBrands": "به‌جز این برندها (شناسهٔ ورودی)",
  "coupon.rule_setting.WINDOW.startsAt": "شروع",
  "coupon.rule_setting.WINDOW.endsAt": "پایان",
  "coupon.rule_setting.USAGE_LIMIT.maxTotal": "تعداد کل استفاده",
  "coupon.rule_setting.USAGE_LIMIT.maxPerCustomer": "تعداد استفاده برای هر مشتری",
  "coupon.rule_setting.USAGE_LIMIT.scope": "شمارش در سطح",
  "coupon.rule_setting.CUSTOMER_ALLOWLIST.userIds": "مشتریان",
  "coupon.rule_setting.VIP_ONLY.tag": "برچسب مشتری",
  "coupon.rule_setting.CURRENCY.currency": "ارز",
  "coupon.rule_setting.CURRENCY.in": "ارزها",
  "coupon.rule_setting.CUSTOMER_GROUP.in": "در این گروه‌ها",
  "coupon.rule_setting.CUSTOMER_GROUP.notIn": "خارج از این گروه‌ها",
  "coupon.rule_setting.SHIP_TO_DIVISION.divisionIds": "مکان‌ها",
  "coupon.rule_setting.COUNTRY.in": "ارسال به این کشورها",
  "coupon.rule_setting.COUNTRY.notIn": "عدم ارسال به این کشورها",
  "coupon.rule_setting.PERCENTAGE.percent": "درصد تخفیف",
  "coupon.rule_setting.FIXED.cents": "مبلغ تخفیف",
  "coupon.rule_setting.CAP.maxCents": "بیشترین تخفیف",
  "coupon.rule_setting.TIERED.tiers": "پله‌ها",
  "coupon.rule_setting.TIERED.tiers.minCents": "وقتی جمع جزء به این مبلغ برسد",
  "coupon.rule_setting.TIERED.tiers.percent": "درصد تخفیف",
  "coupon.rule_setting.TIERED.tiers.cents": "مبلغ تخفیف",
  "coupon.rule_setting.BUY_X_GET_Y.buy": "قطعه‌های خریداری‌شده",
  "coupon.rule_setting.BUY_X_GET_Y.get": "قطعه‌های تخفیف‌دار",
  "coupon.rule_setting.BUY_X_GET_Y.discountPercent": "درصد تخفیف آن قطعه‌ها",
  "coupon.rule_setting.GIFT_WITH_PURCHASE.giftProductId": "محصول هدیه",
  "coupon.rule_setting.GIFT_WITH_PURCHASE.minCents": "حداقل جمع جزء",
};
