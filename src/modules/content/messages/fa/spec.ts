/** Persian catalog — specs (M27 T27.9 batch D). */
export const faSpec: Readonly<Record<string, string>> = {
  "spec.forms_are_the_instances":
    "فرم‌های مشخصات، با گروه‌ها و کلیدهایشان، میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه (سازمان ریشه) یا دارندهٔ این مجوز با «:all_orgs» می‌تواند آن‌ها را بسازد، تغییر دهد، ترتیبشان را عوض کند، ترجمه کند یا حذف کند.",
  "spec.no_spec_form_applies_to_this": "هیچ فرم مشخصاتی برای این ورودی اعمال نمی‌شود.",
  "spec.provide_at_least_one_slug_to": "برای مقایسه حداقل یک اسلاگ بدهید.",
  "spec.no_comparable_published_entries_found": "هیچ ورودی منتشرشدهٔ قابل مقایسه‌ای یافت نشد.",
  "spec.spec_form_not_found": "فرم مشخصات یافت نشد.",
  "spec.spec_group_not_found": "گروه مشخصات یافت نشد.",
  "spec.spec_key_not_found": "کلید مشخصات یافت نشد.",
  "spec.config_min_must_be_config_max": "config.min باید ≤ config.max باشد.",
  "spec.config_maxlength_must_be_a_positive": "config.maxLength باید یک عدد صحیح مثبت باشد.",
  "spec.a_spec_form_with_that_key": "فرم مشخصاتی با این کلید از قبل وجود دارد.",
  "spec.all_ids_must_be_groups_of":
    "ترتیب تازه باید همهٔ گروه‌های این فرم را، هرکدام دقیقاً یک بار، فهرست کند.",
  "spec.a_select_multiselect_key_requires_at":
    "یک کلید SELECT/MULTISELECT به حداقل یک گزینه نیاز دارد.",
  "spec.subfield_has_values":
    "حذف «{field}» باعث می‌شود {count} آیتم ذخیره‌شده پاسخی را نگه دارند که دیگر هیچ تعریفی ندارد. " +
    "ابتدا آن را از همان ورودی‌ها پاک کنید.",
  "spec.option_has_values":
    "حذف {options} باعث می‌شود {count} مقدار ذخیره‌شده گزینه‌ای را نگه دارد که این کلید دیگر ارائه " +
    "نمی‌کند — آن ورودی‌ها آن را به‌صورت عمومی نمایش می‌دهند و دیگر قابل ذخیره نیستند. ابتدا آن را " +
    "از همان ورودی‌ها پاک کنید.",
  "spec.a_key_with_that_machine_key": "کلیدی با این کلید ماشینی از قبل در این گروه وجود دارد.",
  "spec.all_ids_must_be_keys_of":
    "ترتیب تازه باید همهٔ کلیدهای این گروه را، هرکدام دقیقاً یک بار، فهرست کند.",
  "spec.values_invalid": "برخی مقادیر مشخصات نیاز به بررسی دارند.",
  // پیام‌های پویا (درون‌ریزی‌شده) مشخصات (M27 T27.9b).
  "spec.value_key_not_in_form": "مقدار به کلیدی خارج از فرم تفکیک‌شده ارجاع می‌دهد: {keyId}.",
  "spec.disabled_group_unknown": "disabledGroupIds به گروه ناشناختهٔ {id} ارجاع می‌دهد.",
  "spec.disabled_key_unknown": "disabledKeyIds به کلید ناشناختهٔ {id} ارجاع می‌دهد.",
  "spec.value_for_disabled_key":
    "درخواست هم‌زمان به کلید {keyId} پاسخ می‌دهد و آن را غیرفعال می‌کند. یکی از این دو را بفرستید — " +
    "وضعیت ذخیره‌شده تنها می‌تواند یکی از آن‌ها را نگه دارد.",
  "spec.compare_too_many": "حداکثر {max} ورودی را می‌توان هم‌زمان مقایسه کرد.",
  // ترجمهٔ برچسب گزینه‌ها فقط می‌تواند گزینه‌های موجود را بازبرچسب‌گذاری کند (T28.7).
  "spec.option_label_unknown_value":
    "برچسب گزینه به مقداری ارجاع می‌دهد که جزو گزینه‌های این کلید نیست: {value}.",
  "spec.group_requires_subfield": "یک ردیف مشخصهٔ گروهی حداقل به یک فیلد نیاز دارد.",
  "spec.group_too_deep": "ردیف‌های مشخصه تا این عمق تودرتو نمی‌شوند.",
  "spec.subfield_key_invalid": "کلید فیلد «{key}» باید حروف کوچک، رقم و زیرخط باشد.",
  "spec.subfield_key_duplicate": "دو فیلد کلید «{key}» را به اشتراک گذاشته‌اند.",
};
