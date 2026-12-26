/** Persian catalog — the field registry (M35 T35.1c). */
export const faField: Readonly<Record<string, string>> = {
  "field_set.not_found": "این مجموعهٔ فیلد وجود ندارد یا بازنشسته شده است.",
  "field_set.sets_are_the_instances":
    "مجموعه‌های فیلد میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه می‌تواند آن‌ها را بسازد، تغییر دهد یا حذف کند.",
  "field_set.key_exists": "مجموعهٔ فیلدی با این کلید از قبل وجود دارد.",
  "field_set.in_use":
    "{count} تعریف فیلد هنوز این مجموعه را به کار می‌برند. ابتدا پیوندشان را بردارید یا مجموعه را غیرفعال کنید.",
  "field_set.bound_to_group":
    "این مجموعه پیوست‌های {groups} را توصیف می‌کند و بارگذاری‌ها با آن سنجیده می‌شوند. تا وقتی چنین است نمی‌توان آن را حذف یا بازنشسته کرد یا کلیدش را تغییر داد.",
  "field_set.member_key_invalid":
    "کلید عضو «{key}» نامعتبر است — از حروف کوچک، رقم و زیرخط استفاده کنید و با حرف شروع کنید.",
  "field_set.member_key_duplicate":
    "دو عضو کلید «{key}» را به اشتراک گذاشته‌اند (جایگاه {first} و {second}). کلید عضو نشانی مقدار ذخیره‌شده است، پس تکرار آن یکی را غیرقابل‌خواندن می‌کند.",
  "field_set.member_not_on_surface":
    "مجموعهٔ «{set}» روی سطح {surface} قابل استفاده نیست: عضو «{member}» از نوع «{type}» است که این سطح نمی‌پذیرد.",
  "field_set.member_retyped":
    "نوع عضو «{member}» از مجموعهٔ «{set}» نمی‌تواند از «{from}» به «{to}» تغییر کند. مقادیر ذخیره‌شده همان بایت‌ها را نگه می‌دارند و معنایشان عوض می‌شود و هیچ‌چیز آن را گزارش نمی‌کند. به‌جایش عضو را حذف کنید و عضوی تازه با کلید دیگر بیفزایید.",
  "field_set.member_has_values":
    "حذف عضو «{member}» باعث می‌شود {count} مقدار ذخیره‌شده در «{field}» بی‌صاحب بماند. این مقادیر نگه داشته می‌شوند و حذف نمی‌شوند — برای ادامه تأیید کنید.",
  "field_set.both_sources":
    "این فیلد هم «{slot}» خودش را تعریف کرده و هم به مجموعهٔ «{set}» اشاره می‌کند. دو منبع برای یک شکل مبهم است — یکی را بردارید.",
  "field_set.type_holds_no_members": "فیلد «{type}» عضوی نگه نمی‌دارد، پس مجموعهٔ فیلد نمی‌پذیرد.",
  "field.computed_not_writable":
    "مقدار این فیلد از روی فیلدهای دیگر محاسبه می‌شود، پس مستقیم قابل تنظیم نیست.",
  "field.computed_self": "فیلد «{key}» نمی‌تواند از روی خودش محاسبه شود.",
  "field.computed_unknown_input":
    "فیلد «{key}» از «{input}» محاسبه می‌شود که از فیلدهای این رکورد نیست.",
  "field.computed_cycle": "این فیلدهای محاسبه‌شده در یک حلقه به هم وابسته‌اند: {cycle}.",
  "field.computed_too_deep": "محاسبهٔ «{key}» بیش از {max} سطح تودرتو است.",
  "field.computed_too_large": "محاسبهٔ «{key}» بیش از {max} جزء دارد.",
  "field.computed_input_not_numeric":
    "فیلد «{key}» مقدار «{input}» را جمع می‌زند که فیلدی از نوع «{type}» است و عددی در خود ندارد.",
  "field.required": "تکمیل این فیلد الزامی است.",
  "field.invalid": "این مقدار معتبر نیست.",
  "field.unknown_key": "فیلد ناشناخته.",
  "field.type_deprecated":
    "نوع فیلد «{type}» در حال بازنشستگی است و برای فیلد جدید قابل استفاده نیست. {reason} فیلدهای موجود از این نوع همچنان کار می‌کنند.",
  "field.type_deprecated_use":
    "نوع فیلد «{type}» در حال بازنشستگی است و برای فیلد جدید قابل استفاده نیست — به‌جایش از «{replacement}» استفاده کنید. {reason} فیلدهای موجود از این نوع همچنان کار می‌کنند.",
  "field.hidden_not_writable":
    "این فیلد تا وقتی «{field}» مقدار فعلی‌اش را دارد نمایش داده نمی‌شود، پس ذخیره نمی‌شود.",
  "field.not_writable": "شما اجازهٔ تغییر این فیلد را ندارید.",
  "field.permission_unknown":
    "فیلد «{key}» به دسترسی‌ای اشاره می‌کند که وجود ندارد: «{permission}».",
  "field.permission_unreachable":
    "فیلد «{key}» به دسترسی‌ای اشاره می‌کند که به هیچ نقشی داده نمی‌شود («{permission}»)، پس هیچ‌کس هرگز نمی‌تواند از آن استفاده کند. دسترسی‌ای انتخاب کنید که یکی از توانمندی‌های موجود پوشش می‌دهد، یا آن را به فهرست اضافه کنید.",
  "field.condition_self": "فیلد «{key}» نمی‌تواند به خودش وابسته باشد.",
  "field.condition_unknown_field":
    "فیلد «{key}» به «{target}» وابسته است که از فیلدهای این رکورد نیست.",
  "field.condition_cycle": "این فیلدها در یک حلقه به هم وابسته‌اند: {cycle}.",
  "field.not_on_surface": "فیلد «{type}» روی سطح {surface} قابل استفاده نیست.",
  "field.unknown_type": "نوع فیلدی به نام «{type}» وجود ندارد.",
  "field.type_unavailable":
    "فیلد «{key}» از نوعی است که روی این سامانه نصب نیست («{type}»). مقدار آن نگه داشته می‌شود و تا وقتی ماژولی که این نوع را فراهم می‌کند فعال نشود، قابل تغییر نیست.",
  "field.text.must_be_text": "این مقدار باید متن باشد.",
  "field.text.too_short": "حداقل {min} نویسه لازم است.",
  "field.text.pattern": "با قالب موردنیاز مطابقت ندارد.",
  "field.text.checksum": "این شماره معتبر نیست: رقم‌های آن را بررسی کنید.",
  "field.text.too_long": "حداکثر {max} نویسه مجاز است.",
  "field.number.invalid": "یک عدد معتبر وارد کنید.",
  "field.number.must_be_number": "این مقدار باید عدد باشد، نه متن.",
  "field.number.too_small": "حداقل {min} باشد.",
  "field.number.too_large": "حداکثر {max} باشد.",
  "field.number.must_be_integer": "باید عدد صحیح باشد.",
  "field.boolean.invalid": "یک مقدار بله/خیر معتبر وارد کنید.",
  "field.date.invalid": "یک تاریخ معتبر در قالب ISO 8601 وارد کنید، مانند 2026-08-27.",
  "field.select.invalid_option": "یک گزینهٔ معتبر انتخاب کنید.",
  "field.multiselect.not_a_list": "یک یا چند گزینهٔ معتبر انتخاب کنید.",
  "field.multiselect.invalid_option": "«{value}» گزینه‌ای معتبر نیست.",
  "field.multiselect.duplicate": "«{value}» دو بار انتخاب شده است.",
  "field.email.invalid": "یک نشانی ایمیل معتبر وارد کنید.",
  "field.phone.invalid": "یک شمارهٔ تلفن معتبر وارد کنید.",
  "field.url.invalid": "یک پیوند معتبر وارد کنید که با http:// یا https:// شروع شود.",
  "field.media.invalid": "یک ارجاع رسانهٔ معتبر وارد کنید.",
  "field.media.not_found": "این رسانه وجود ندارد.",
  "field.media.wrong_kind": "این مورد باید {kind} باشد.",
  "field.album.too_many": "یک آلبوم حداکثر {max} آیتم می‌پذیرد.",
  "field.gallery.not_a_list": "یک فهرست از رسانه‌ها انتظار می‌رفت.",
  "field.gallery.invalid_items": "برخی آیتم‌ها ذخیره نشدند.",
  "field.reference.not_found": "این مطلب وجود ندارد.",
  "field.reference.wrong_type": "مطلب پیوندشده باید از نوع «{type}» باشد.",
  "field.taxonomy.single_only": "این فیلد تنها یک اصطلاح می‌پذیرد.",
  "field.group.not_a_list": "یک فهرست انتظار می‌رفت.",
  "field.group.too_deep": "گروه‌ها تا این عمق تودرتو نمی‌شوند.",
  "field.group.invalid_items": "برخی آیتم‌ها ذخیره نشدند.",
  "field.file.invalid": "یک فایل معتبر پیوست کنید.",
  "field.item_set.not_a_list": "یک فهرست از آیتم‌ها انتظار می‌رفت.",
  "field.item_set.too_deep": "آیتم‌ها تا این عمق تودرتو نمی‌شوند.",
  "field.item_set.invalid_items": "برخی آیتم‌ها ذخیره نشدند.",
  "field.item_set.key_required": "هر آیتم به شناسهٔ خودش نیاز دارد.",
  "field.item_set.key_duplicate": "دو آیتم شناسهٔ «{key}» را به اشتراک گذاشته‌اند.",
};
