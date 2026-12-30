/** Persian catalog — taxonomies & terms (M27 T27.7 batch B). */
export const faTaxonomy: Readonly<Record<string, string>> = {
  "taxonomy.vocabularies_are_the_instances":
    "طبقه‌بندی‌ها و دسته‌هایشان میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه، یا کسی که مجوزش همهٔ سازمان‌ها را در بر می‌گیرد، می‌تواند آن‌ها را بسازد، تغییر دهد، ترتیبشان را عوض کند، ترجمه کند یا حذف کند.",
  "taxonomy.not_found": "دسته‌بندی پیدا نشد.",
  "taxonomy.in_use":
    "طبقه‌بندی «{key}» هنوز در حال استفاده است و حذف نمی‌شود. فیلدهای دارای آن: {fields}. ورودی‌های دارای ترم‌های آن: {entries}.",
  "taxonomy.key_exists": "دسته‌بندی‌ای با این کلید از قبل وجود دارد.",
  "term.not_found": "ترم پیدا نشد.",
  "term.image_asset_unknown": "این تصویر دیگر در کتابخانه نیست. تصویر دیگری انتخاب کنید.",
  "term.spec_form_unknown": "این فرم مشخصات وجود ندارد یا خاموش است. فرم دیگری انتخاب کنید.",
  "term.parent_unknown": "ترم والد وجود ندارد.",
  "term.slug_exists": "ترمی با این اسلاگ از قبل وجود دارد.",
  "term.move_into_descendant": "نمی‌توان یک ترم را زیر زیرمجموعهٔ خودش منتقل کرد.",
  "term.reorder_siblings":
    "ترتیب تازه باید همهٔ شاخه‌های زیر این والد را، هرکدام دقیقاً یک بار، فهرست کند. ترتیب ناقص بخشی " +
    "را جابه‌جا می‌کند و بقیه را سر جای قبلی می‌گذارد.",
  "term.taxonomy_flat": "این دسته‌بندی تخت (غیرسلسله‌مراتبی) است و ترم‌ها نمی‌توانند تودرتو شوند.",
  "term.parent_other_taxonomy": "ترم والد به یک دسته‌بندی دیگر تعلق دارد.",
  "term.icon_or_image": "یک نماد یا یک تصویر انتخاب کنید، نه هر دو را.",
  "term.of_another_taxonomy": "این واژه به «{taxonomyKey}» تعلق ندارد.",
  "term.invalid_terms": "برخی ترم‌های دسته‌بندی نامعتبر هستند.",
  "term.unknown": 'ترم "{id}" وجود ندارد.',
  "term.taxonomy_not_applicable": 'دسته‌بندی "{taxonomy}" برای نوع "{type}" کاربرد ندارد.',
  "taxonomy.unknown_content_type_keys": "کلید(های) نوع محتوای ناشناخته: {keys}.",
  "term.too_deep": "ترم‌ها نمی‌توانند بیش از {max} سطح تودرتو شوند.",
  "term.too_many": "هر دسته‌بندی حداکثر می‌تواند {max} ترم داشته باشد.",
};
