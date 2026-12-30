/**
 * Persian catalog — tax, prices, customer groups, price lists and campaigns
 * (M29). Mirrors `en/pricing.ts` key for key.
 */
export const faPricing: Readonly<Record<string, string>> = {
  "tax.class_not_found": "کلاس مالیاتی «{key}» پیدا نشد.",
  "tax.no_default_class": "هیچ کلاس مالیاتی پیش‌فرضی تنظیم نشده است.",
  "tax.class_exists": "کلاس مالیاتی «{key}» از قبل وجود دارد.",
  "tax.default_class_required":
    "یک کلاس مالیاتی پیش‌فرض لازم است — ابتدا کلاس دیگری را پیش‌فرض کنید.",
  "tax.zones_are_the_instances":
    "منطقه‌های مالیاتی متعلق به کل سامانه‌اند. برای حذف، در سازمان اصلی کار کنید.",
  "tax.default_zone_changed":
    "هم‌زمان منطقهٔ دیگری پیش‌فرض شد. منطقه‌ها را بررسی و دوباره تلاش کنید.",
  "tax.default_zone_required":
    "یک منطقهٔ مالیاتی پیش‌فرض لازم است — ابتدا منطقهٔ دیگری را پیش‌فرض کنید.",
  "tax.zone_not_found": "منطقهٔ مالیاتی «{key}» پیدا نشد.",
  "tax.class_filter_unknown": "کلاس مالیاتی «{key}» برای فیلتر وجود ندارد.",
  "tax.zone_filter_unknown": "منطقهٔ مالیاتی «{key}» برای فیلتر وجود ندارد.",
  "tax.zone_exists": "منطقهٔ مالیاتی «{key}» از قبل وجود دارد.",
  "tax.rates_are_the_instances":
    "نرخ‌های مالیات مال کل سامانه‌اند. برای حذف، از طرف سازمان اصلی اقدام کنید.",
  "tax.class_is_untaxed": "این کلاس مالیاتی نرخ صفر یا معاف است، پس نرخ‌هایش باید ۰٪ باشند.",
  "tax.class_still_charges":
    "{count} نرخ فعال این کلاس هنوز مالیات می‌گیرد. اول آن‌ها را پایان دهید یا ۰٪ کنید.",
  "tax.rate_not_found": "این نرخ مالیات پیدا نشد.",
  "tax.rate_overlap":
    "نرخ فعال دیگری ({name}) بخشی از این بازه را پوشش می‌دهد — هر لحظه باید دقیقاً یک نرخ داشته باشد.",
  "tax.class_in_use":
    "کلاس مالیاتی «{key}» هنوز در کار است: {blockers}. ابتدا کلاس دیگری به آن‌ها بدهید.",
  "tax.class_use.rates": "{count} نرخ مالیات",
  "tax.class_use.shippingMethods": "{count} روش ارسال",
  "tax.class_use.products": "{count} محصول",
  "tax.class_use.trashedProducts": "{count} محصول در سطل زباله",
  "tax.class_use.contentTypes": "{count} نوع محتوا",
  "tax.classes_are_the_instances":
    "کلاس‌های مالیاتی متعلق به کل سامانه‌اند. برای حذف، در سازمان اصلی کار کنید.",
  "tax.class_inactive": "این کلاس مالیاتی بازنشسته شده و برای محصول تازه قابل انتخاب نیست.",
  "tax.still_referenced": "هنوز {count} نرخ به آن ارجاع می‌دهد.",
  "tax.invalid_key": "کلید فقط حروف کوچک، رقم، خط تیره و زیرخط می‌پذیرد.",
  "tax.invalid_date": "تاریخ معتبر نیست.",
  "tax.window_inverted": "پایان بازه باید بعد از شروع آن باشد.",
  "tax.components_required": "هر نرخ حداقل به یک جزء نیاز دارد.",
  "tax.component_invalid": "هر جزء باید آبجکتی با کلید و درصد باشد.",
  "tax.component_duplicate": "دو جزء کلید یکسان دارند.",
  "tax.component_percent_range": "درصد هر جزء باید بین ۰ تا ۱۰۰ باشد.",
  // شناسه مالیاتی (T29.8)
  "tax.vat_id_empty": "شماره مالیاتی را وارد کنید.",
  "tax.vat_id_unknown_country": "این شماره مالیاتی با کد کشور شناخته‌شده‌ای شروع نمی‌شود.",
  "tax.vat_id_bad_format": "این شماره مالیاتی برای کشورش معتبر نیست.",
  "tax.vat_id_bad_checksum": "رقم کنترلی این شماره مالیاتی درست نیست.",
  "tax.vat_id_invalid": "این شماره مالیاتی معتبر نیست.",
  "tax.exemption_needs_confirm_capability":
    "برای ثبت معافیت مالیاتی، مجوز تأیید اطلاعات مالیاتی لازم است.",
  "tax.exemption_reference_required": "برای معافیت مالیاتی، شماره گواهی لازم است.",
  // یادداشت‌های قانونی فاکتور (T29.8)
  "tax.note.reverse_charge":
    "مالیات معکوس — پرداخت مالیات بر عهدهٔ خریدار است (مادهٔ ۱۹۶ دستورالعمل ۲۰۰۶/۱۱۲/EC).",
  "tax.note.reverse_charge_goods":
    "تحویل درون‌اتحادیه‌ای کالا، معاف از مالیات بر ارزش افزوده (مادهٔ ۱۳۸ دستورالعمل ۲۰۰۶/۱۱۲/EC). مالیات تحصیل کالا بر عهدهٔ خریدار است.",
  "tax.note.export": "صادرات با نرخ صفر. هرگونه عوارض یا مالیات ورودی در مقصد بر عهدهٔ گیرنده است.",
  "tax.note.export_goods":
    "صادرات کالا، معاف از مالیات بر ارزش افزوده (مادهٔ ۱۴۶ دستورالعمل ۲۰۰۶/۱۱۲/EC). هرگونه عوارض یا مالیات ورودی در مقصد بر عهدهٔ گیرنده است.",
  "tax.note.outside_scope":
    "خارج از شمول مالیات بر ارزش افزودهٔ اتحادیهٔ اروپا: محل ارائهٔ خدمت جایی است که مشتری در آن قرار دارد، بیرون از اتحادیهٔ اروپا (مواد ۴۴، ۵۸ و ۵۹ دستورالعمل ۲۰۰۶/۱۱۲/EC).",
  "tax.note.exempt_customer": "معاف از مالیات بر اساس گواهی معافیت مشتری.",
  // قیمت‌های ثبت‌شده (T29.9)
  "price.not_a_number": "قیمت باید عدد باشد.",
  "price.not_integer": "قیمت باید عددی صحیح بر حسب کوچک‌ترین واحد ارز باشد.",
  "price.negative": "قیمت نمی‌تواند منفی باشد.",
  "price.compare_at_below_price": "قیمت «قبلاً» نمی‌تواند کمتر از قیمت فعلی باشد.",
  "price.invalid_date": "تاریخ معتبر نیست.",
  "price.window_inverted": "پایان بازه باید بعد از شروع آن باشد.",
  "price.not_found": "این قیمت پیدا نشد.",
  "price.list_currency_mismatch": "این لیست قیمت برای {list} است و این قیمت به {currency} ثبت شده.",
  // گروه‌های مشتری و لیست‌های قیمت (T29.10)
  "customer_group.not_found": "این گروه مشتری پیدا نشد.",
  "customer_group.seed.default.name": "خرده‌فروشی",
  "customer_group.exists": "گروه مشتری با این کلید از قبل وجود دارد.",
  "customer_group.default_required": "یک گروه پیش‌فرض لازم است — ابتدا گروه دیگری را پیش‌فرض کنید.",
  "customer_group.in_use":
    "هنوز {members} مشتری، {priceLists} لیست قیمت و {plans} طرح عضویت از آن استفاده می‌کنند.",
  "customer_group.default_conflict":
    "همزمان گروه دیگری پیش‌فرض شد. گروه‌ها را دوباره ببینید و دوباره تلاش کنید.",
  "customer_group.invalid_key": "کلید فقط حروف کوچک، رقم، خط تیره و زیرخط می‌پذیرد.",
  "price_list.has_prices":
    "این لیست قیمت هنوز {prices} قیمت دارد که همراه آن حذف می‌شوند. برای ادامه، حذف را تأیید کنید.",
  "price_list.not_found": "این لیست قیمت پیدا نشد.",
  "price_list.exists": "لیست قیمت با این کلید از قبل وجود دارد.",
  "price_list.window_inverted": "پایان بازه باید بعد از شروع آن باشد.",
  "price_list.invalid_date": "تاریخ معتبر نیست.",
  // کمپین‌ها (T29.11)
  "campaign.not_found": "این کمپین پیدا نشد.",
  "campaign.exists": "کمپینی با این کلید از قبل وجود دارد.",
  "campaign.invalid_key": "کلید فقط حروف کوچک، رقم، خط تیره و زیرخط می‌پذیرد.",
  "campaign.invalid_date": "تاریخ معتبر نیست.",
  "campaign.window_inverted": "پایان فروش باید بعد از شروع آن باشد.",
  "campaign.currency_required": "فروش مبلغی باید ارزش را مشخص کند.",
  "campaign.currency_unknown": "این ارز وجود ندارد.",
  "campaign.value_negative": "مقدار فروش نمی‌تواند منفی باشد.",
  "campaign.percent_too_high": "این بیشتر از {max}٪ است که یک فروش می‌تواند کم کند.",
  "campaign.targets_required": "این دامنه حداقل به یک هدف نیاز دارد.",
};
