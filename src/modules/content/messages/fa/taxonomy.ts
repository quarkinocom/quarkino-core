/** Persian catalog — taxonomies & terms (M27 T27.7 batch B). */
export const faTaxonomy: Readonly<Record<string, string>> = {
  "taxonomy.vocabularies_are_the_instances":
    "طبقه‌بندی‌ها و دسته‌هایشان میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه، یا کسی که مجوزش همهٔ سازمان‌ها را در بر می‌گیرد، می‌تواند آن‌ها را بسازد، تغییر دهد، ترتیبشان را عوض کند، ترجمه کند یا حذف کند.",
  "taxonomy.not_found": "طبقه‌بندی پیدا نشد.",
  "taxonomy.in_use":
    "طبقه‌بندی «{key}» هنوز در حال استفاده است و حذف نمی‌شود. فیلدهای دارای آن: {fields}. ورودی‌های دارای دسته‌های آن: {entries}.",
  "taxonomy.key_exists": "طبقه‌بندی‌ای با این کلید از قبل وجود دارد.",
  "term.not_found": "دسته پیدا نشد.",
  "term.image_asset_unknown": "این تصویر دیگر در کتابخانه نیست. تصویر دیگری انتخاب کنید.",
  "term.spec_form_unknown": "این فرم مشخصات وجود ندارد یا خاموش است. فرم دیگری انتخاب کنید.",
  "term.parent_unknown": "دستهٔ والد وجود ندارد.",
  "term.slug_exists": "دسته‌ای با این اسلاگ از قبل وجود دارد.",
  "term.move_into_descendant": "نمی‌توان یک دسته را زیر زیرمجموعهٔ خودش منتقل کرد.",
  "term.reorder_siblings":
    "ترتیب تازه باید همهٔ شاخه‌های زیر این والد را، هرکدام دقیقاً یک بار، فهرست کند. ترتیب ناقص بخشی " +
    "را جابه‌جا می‌کند و بقیه را سر جای قبلی می‌گذارد.",
  "term.taxonomy_flat": "این طبقه‌بندی تخت (غیرسلسله‌مراتبی) است و دسته‌ها نمی‌توانند تودرتو شوند.",
  "term.parent_other_taxonomy": "دستهٔ والد به طبقه‌بندی دیگری تعلق دارد.",
  "term.icon_or_image": "یک نماد یا یک تصویر انتخاب کنید، نه هر دو را.",
  "term.of_another_taxonomy": "این دسته به «{taxonomyKey}» تعلق ندارد.",
  "term.invalid_terms": "برخی از دسته‌های انتخاب‌شده معتبر نیستند.",
  "term.unknown": "دستهٔ «{id}» وجود ندارد.",
  "term.taxonomy_not_applicable": "طبقه‌بندی «{taxonomy}» برای نوع «{type}» کاربرد ندارد.",
  "taxonomy.unknown_content_type_keys": "کلید(های) نوع محتوای ناشناخته: {keys}.",
  "term.too_deep": "دسته‌ها نمی‌توانند بیش از {max} سطح تودرتو شوند.",
  "term.too_many": "هر طبقه‌بندی حداکثر می‌تواند {max} دسته داشته باشد.",
};
