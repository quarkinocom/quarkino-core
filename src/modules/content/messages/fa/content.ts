/** Persian catalog — content engine: types, fields, entries, blocks, albums, references (M27 T27.7 batch B). */
export const faContent: Readonly<Record<string, string>> = {
  "content.sort_with_search":
    "جست‌وجوی «q» بر اساس ارتباط مرتب می‌شود و نمی‌تواند «sort» هم بگیرد. یکی را حذف کنید.",
  // ── content types / fields ─────────────────────────────────────────────
  "content.type_not_found": "نوع محتوا پیدا نشد.",
  "content.field_not_attached": "این فیلد به این نوع محتوا متصل نیست.",
  "content.negative_reaction_not_offered": "این محتوا واکنش منفی نمی‌پذیرد.",
  "content.relation_type_unknown": "«{type}» رابطه‌ای نیست که این سامانه ارائه کند.",
  "content.relation_target_unknown": "«{targetType}» از انواع قابل ذخیره نیست.",
  "entry.seo_path_not_rooted": "باید مسیری از همین سایت باشد که با «/» شروع می‌شود.",
  "entry.seo_keyword_too_long": "هر کلیدواژه حداکثر {limit} نویسه می‌تواند داشته باشد.",
  "entry.purge_needs_trash": "فقط ورودیِ داخل سطل زباله برای همیشه حذف می‌شود.",
  "entry.purge_in_use": "این ورودی هنوز {what} دارد و حذف نمی‌شود.",
  "entry.hierarchy_not_enabled": "این نوع محتوا تودرتو نمی‌شود.",
  "entry.parent_is_self": "یک محتوا نمی‌تواند والد خودش باشد.",
  "entry.parent_wrong_type": "والد باید از همان نوع محتوا باشد.",
  "entry.parent_wrong_locale": "والد باید به همان زبان باشد.",
  "entry.parent_wrong_organization": "والد باید متعلق به همان سازمان باشد.",
  "entry.parent_would_cycle": "آن والد زیر این محتوا قرار دارد و حلقه می‌سازد.",
  "entry.hierarchy_too_deep": "این نوع محتوا حداکثر {max} سطح تودرتو می‌شود.",
  "entry.template_cannot_publish":
    "این یک الگو است. الگوها نقطه شروعی برای رونوشت‌گرفتن هستند و هرگز منتشر نمی‌شوند.",
  "entry.restriction_excludes_you":
    "یکی از نقش‌های خودتان را هم بگنجانید؛ وگرنه دیگر نمی‌توانید این نوشته را باز کنید.",
  "entry.template_needs_unpublish":
    "پیش از تبدیل این محتوا به الگو، آن را از انتشار خارج کنید؛ وگرنه یک صفحه زنده بدون اطلاع کسی ناپدید می‌شود.",
  "entry.pinning_not_enabled": "این نوع محتوا سنجاق‌کردن را ارائه نمی‌کند.",
  "entry.pin_order_not_integer": "ترتیب سنجاق باید عددی صحیح باشد.",
  "entry.pin_until_invalid": "زمان پایان سنجاق باید یک تاریخ و ساعت باشد.",
  "entry.pin_until_in_the_past": "زمان پایان سنجاق نمی‌تواند در گذشته باشد.",
  "entry.pin_until_too_far": "سنجاق نمی‌تواند بیش از {days} روز دوام بیاورد.",
  "content.not_found": "محتوا پیدا نشد.",
  "content.locale_not_available": "این محتوا به زبان درخواست‌شده در دسترس نیست.",
  "content.field_not_found": "فیلد محتوا پیدا نشد.",
  "content.relation_not_found": "رابطه پیدا نشد.",
  "content.type_in_use":
    "«{key}» هنوز {entries} ورودی، {fields} فیلد و {templates} قالب چیدمان دارد و حذف نمی‌شود.",
  "content.type_key_exists": "نوع محتوایی با این کلید از قبل وجود دارد.",
  "content.field_key_exists": "فیلد محتوایی با این کلید از قبل وجود دارد.",
  "content.field_definitions_are_the_instances":
    "فیلدهای محتوا میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه می‌تواند آن‌ها را بسازد، تغییر دهد، بازنشسته یا حذف کند.",
  "content.types_are_the_instances":
    "نوع‌های محتوا میان همهٔ سازمان‌ها مشترک‌اند؛ از این رو فقط تیم خود سامانه می‌تواند نوعی بسازد یا آن و فیلدهایش را تغییر دهد.",
  "content.field_inactive": "فیلد «{key}» غیرفعال است و نمی‌توان آن را به یک نوع وصل کرد.",
  "content.field_id_unknown": "شناسهٔ فیلد وجود ندارد.",
  "content.field_referenced_by_type":
    "فیلد «{key}» هنوز در {places} به کار رفته است و نمی‌توان آن را جدا کرد. ابتدا آنها را تغییر دهید.",
  "content.field_reference_unknown": "«{key}» وجود ندارد، پس فیلد نمی‌تواند به آن اشاره کند.",
  "content.field_already_attached": "این فیلد از قبل به این نوع محتوا متصل شده است.",
  // ── preview ────────────────────────────────────────────────────────────
  "content.preview_not_configured":
    "پیش‌نمایش پیکربندی نشده است (یک کلید مخفی پیش‌نمایش تنظیم کنید).",
  "content.preview_unavailable": "پیش‌نمایش در دسترس نیست.",
  "content.preview_token_invalid": "توکن پیش‌نمایش نامعتبر یا منقضی شده است.",
  "content.preview_token_revoked": "این پیوند پیش‌نمایش باطل شده است. پیوند تازه‌ای درخواست کنید.",
  "content.preview_token_mismatch": "توکن پیش‌نمایش با این محتوا مطابقت ندارد.",
  // ── breadcrumb `via` ───────────────────────────────────────────────────
  "content.breadcrumb_via_term_invalid":
    "مقدار `via` نامعتبر است: انتظار `term:<taxonomy>/<slug>` می‌رفت.",
  "content.breadcrumb_via_taxonomy_unknown": "دسته‌بندی ناشناخته در `via`.",
  "content.breadcrumb_via_term_unknown": "ترم ناشناخته در `via`.",
  "content.breadcrumb_not_classified": "این ورودی زیر آن ترم دسته‌بندی نشده است.",
  "content.breadcrumb_via_type_invalid": "مقدار `via` نامعتبر است: انتظار <typeKey>:<slug> می‌رفت.",
  "content.breadcrumb_via_type_unknown": "نوع محتوای ناشناخته در `via`.",
  "content.breadcrumb_via_entry_unknown": "ورودی ناشناخته در `via`.",
  "content.breadcrumb_no_ancestor_ref": "این ورودی به آن نیای اشاره نمی‌کند.",
  // ── field config validation ────────────────────────────────────────────
  "content.field_requires_option": "این نوع فیلد به حداقل یک گزینه نیاز دارد.",
  "content.field_option_source_unknown":
    "هیچ ماژولی در این سامانه فهرست گزینه‌ی «{source}» را عرضه نمی‌کند.",
  "content.field_options_with_source":
    "فیلدی که گزینه‌هایش را از یک فهرست می‌گیرد گزینه‌ای از خودش ندارد.",
  "content.field_facet_needs_own_options":
    "فقط فیلدی که گزینه‌های خودش را دارد می‌تواند فیلتر کاتالوگ باشد.",
  "content.field_option_value_empty":
    "هر گزینه به یک مقدار نیاز دارد؛ مقدار خالی چیزی ذخیره نمی‌کند.",
  "content.field_option_value_duplicate":
    "دو گزینه مقدار «{value}» را مشترک دارند. دومی هرگز قابل انتخاب نیست و مقدار ذخیره‌شده نمی‌تواند " +
    "بگوید کدام‌یک منظور بوده است.",
  "content.field_checksum_invalid":
    "رقم کنترل یکی از {algorithms} است و فقط روی فیلد متنی می‌نشیند.",
  "content.field_pattern_invalid":
    "الگو یک عبارت منظم با حداکثر {max} نویسه و فقط روی فیلد متنی است. نباید گروهی را تکرار کند که خودش تکرار یا انتخاب دارد، به گروه پیشین ارجاع دهد یا بیش از {repeats} تکرار باز داشته باشد.",
  "content.field_range_impossible":
    "کمینه ({min}) از بیشینه ({max}) بزرگ‌تر است، پس هیچ مقداری نمی‌تواند این فیلد را برآورده کند.",
  "content.field_length_range_impossible":
    "minLength ({min}) از maxLength ({max}) بزرگ‌تر است، پس هیچ مقداری نمی‌تواند این فیلد را برآورده کند.",
  "content.field_reference_requires_type": "فیلد REFERENCE به refContentTypeKey نیاز دارد.",
  "content.field_taxonomy_requires_key": "فیلد TAXONOMY به taxonomyKey نیاز دارد.",
  "content.field_group_too_deep": "تودرتویی گروه بیش از حد است (حداکثر ۲ سطح).",
  "content.field_group_requires_subfield": "فیلد GROUP به حداقل یک زیرفیلد نیاز دارد.",
  "content.field_gallery_asset_kind": "assetKind گالری باید IMAGE یا VIDEO باشد.",
  "content.field_album_asset_kind": "assetKind آلبوم باید IMAGE، VIDEO یا RAW باشد.",
  "content.field_album_access": "دسترسی آلبوم باید `public`، `members` یا `lead` باشد.",
  "content.field_lead_form_slug_context": "leadFormSlug فقط روی آلبوم با دسترسی `lead` معتبر است.",
  "content.field_unique_requires_shared":
    "یک فیلد تنها زمانی می‌تواند میان ترجمه‌ها یکتا باشد که مشترک هم باشد.",
  "content.field_shared_nested": "تنها یک فیلد سطح‌اول می‌تواند میان ترجمه‌ها مشترک باشد.",
  "content.field_facet_not_boolean": "`facet` باید `true` یا `false` باشد.",
  "content.field_facet_single_choice": "تنها یک فیلد تک‌انتخابی می‌تواند فیلتر کاتالوگ باشد.",
  "content.field_facet_nested": "تنها یک فیلد سطح‌اول می‌تواند فیلتر کاتالوگ باشد.",
  "content.field_variant_not_boolean": "variantOption باید `true` یا `false` باشد.",
  "content.field_variant_single_choice": "تنها یک فیلد تک‌انتخابی می‌تواند گزینهٔ تنوع باشد.",
  "content.field_variant_nested": "تنها یک فیلد سطح‌اول می‌تواند گزینهٔ تنوع باشد.",
  "content.field_variant_needs_own_options":
    "گزینهٔ تنوع گزینه‌های خودش را نگه می‌دارد و نمی‌تواند آن‌ها را از یک فهرست بگیرد.",
  "content.field_lead_form_slug_empty": "leadFormSlug باید یک رشتهٔ ناخالی باشد.",
  // ── inheritance ────────────────────────────────────────────────────────
  "content.inherit_cycle": "ارث‌بری یک حلقه ایجاد می‌کند.",
  // ── list filter parser ─────────────────────────────────────────────────
  "content.filter_too_deep": "فیلتر بیش از حد تودرتو است.",
  "content.filter_invalid_node": "گرهِ فیلتر نامعتبر است.",
  "content.filter_group_array": "یک گروه فیلتر باید آرایه باشد.",
  "content.filter_too_many": "فیلتر شرط‌های بیش از حد دارد.",
  "content.filter_needs_operator": "یک گزارهٔ فیلتر به عملگر نیاز دارد.",
  "content.filter_in_requires_array": "`in` به یک آرایهٔ ناخالی از مقادیر ساده نیاز دارد.",
  "content.filter_value_scalar": "مقدار گزاره باید ساده باشد، نه فهرست یا شیء.",
  "content.filter_contains_string": "`contains` به یک مقدار رشته‌ای نیاز دارد.",
  "content.filter_surface_too_large":
    "«{key}» روی فهرستی به این بزرگی (بیش از {max} مورد) در دسترس نیست.",
  "content.filter_unknown": "«{key}» فیلتری نیست که این فهرست ارائه کند.",
  "content.filter_ids_take_no_sort":
    "«ids» ترتیب فهرست را تعیین می‌کند، پس «{param}» را نمی‌توان همراه آن فرستاد.",
  "content.surface_unknown": "«{surface}» فهرستی نیست که این API توصیف کند. موجود: {allowed}.",
  "content.filter_wrong_surface": "«{key}» در فهرست {surface} در دسترس نیست.",
  "content.filter_wrong_content_type": "«{key}» بر {type} اعمال نمی‌شود.",
  "content.filter_not_public": "«{key}» برای این فراخوان در دسترس نیست.",
  "content.filter_expected_object": "فیلتر نامعتبر است: انتظار یک شیء JSON می‌رفت.",
  "content.filter_unknown_field": "فیلد فیلتر ناشناخته: {field}",
  "content.filter_attribute_malformed":
    "فیلتر ویژگی یک کلید فیلد و یک مقدار است، به شکل «key:value».",
  "content.filter_unknown_operator": "عملگر فیلتر ناشناخته: {op}",
  "content.filter_operator_needs_scalar": "`{op}` به یک مقدار عددی یا رشته‌ای نیاز دارد.",
  // ── entries ────────────────────────────────────────────────────────────
  "entry.not_found": "ورودی پیدا نشد.",
  "entry.not_deleted": "این ورودی حذف نشده است و چیزی برای بازگرداندن وجود ندارد.",
  "entry.deleted_filter_forbidden": "فهرست کردن ورودی‌های حذف‌شده به اجازهٔ حذف آن‌ها نیاز دارد.",
  "entry.version_not_found": "نسخه پیدا نشد.",
  "entry.slug_needs_alnum": "اسلاگ باید حداقل یک کاراکتر حرفی-عددی داشته باشد.",
  "entry.slug_reserved": "«{slug}» نشانی‌ای است که سایت از آن استفاده می‌کند. رزروشده: {reserved}.",
  "entry.slug_exists": "ورودی‌ای با این اسلاگ برای این نوع و زبان از قبل وجود دارد.",
  "entry.duplicate_name_taken_concurrently":
    "نسخهٔ دیگری هم‌زمان همان اسلاگ یا نشانی را گرفت. دوباره تلاش کنید — نام آزاد بعدی انتخاب می‌شود.",
  "entry.unpublish_after_publish": "unpublishAt باید بعد از publishAt باشد.",
  "entry.seo_fields_invalid": "برخی فیلدهای سئو نیاز به بررسی دارند.",
  "entry.schedule_invalid_datetime": "{label} باید یک تاریخ‌-زمان ISO معتبر باشد.",
  "entry.schedule_template": "این یک الگو است و هرگز منتشر نمی‌شود، پس زمان‌بندی نمی‌شود.",
  "entry.schedule_already_published":
    "این مطلب هم‌اکنون منتشر شده است؛ به‌جای آن زمان لغو انتشارش را تعیین کنید.",
  "entry.schedule_must_be_future": "{label} باید در آینده باشد.",
  "entry.translation_source_not_found": "مطلب مبدأ برای ترجمه پیدا نشد.",
  "entry.translation_locale_exists": "ترجمهٔ «{locale}» از قبل در این گروه وجود دارد.",
  "entry.shared_field_value_taken":
    "مقدار «{value}» برای {field} قبلاً استفاده شده است. این مقدار یک آیتم را در تمام زبان‌ها می‌شناسد، پس قابل استفادهٔ دوباره نیست.",
  "entry.translation_type_mismatch":
    "برای پیوند به‌عنوان ترجمه، مطالب باید از یک نوع محتوای یکسان باشند.",
  // ── entry blocks (composition) ─────────────────────────────────────────
  "block.type_invalid": "blockTypeId باید به یک نوع محتوای فعال از نوع BLOCK اشاره کند.",
  "block.no_nesting": "نمی‌توان بلوک‌ها را داخل یک ورودی از نوع BLOCK ترکیب کرد.",
  "block.not_found": "بلوک روی این ورودی پیدا نشد.",
  "block.id_set_mismatch":
    "ترتیب تازه باید همهٔ بلوک‌های این نوشته را، هرکدام دقیقاً یک بار، فهرست کند.",
  "content.field_reorder_not_a_permutation":
    "ترتیب تازه باید همهٔ فیلدهای متصل به این نوع را، هرکدام دقیقاً یک بار، فهرست کند. شناسه‌ای که به " +
    "اینجا متصل نیست رد می‌شود نه نادیده گرفته: جای بقیه را می‌گیرد.",
  "block.too_many": "یک ورودی حداکثر می‌تواند {max} بلوک داشته باشد.",
  "block.window_backwards": "پایان نمایش بلوک باید پس از آغاز آن باشد.",
  // ── album (gated downloads / lead capture) ─────────────────────────────
  "album.not_found": "فایل دانلود پیدا نشد.",
  "album.email_required": "یک ایمیل معتبر الزامی است.",
  "album.consent_required": "برای دانلود، رضایت الزامی است.",
  "album.not_lead_gated": "این آلبوم پشت یک فرم محافظت نشده است.",
  "album.link_required": "برای این فایل یک لینک دانلود معتبر لازم است.",
  "album.link_invalid": "این لینک دانلود نامعتبر است.",
  "album.link_expired": "این لینک دانلود منقضی شده است.",
  "album.link_used": "این لینک دانلود قبلاً استفاده شده است.",
  "album.link_revoked": "این لینک دانلود پس گرفته شده است.",
  "album.link_network_bound": "این لینک دانلود به یک شبکهٔ دیگر گره خورده است.",
  "album.signin_required": "برای دانلود این فایل وارد شوید.",
  // ── reference integrity ────────────────────────────────────────────────
  "reference.publish_unpublished_refs":
    "انتشار ممکن نیست: برخی ورودی‌های ارجاع‌شده منتشر نشده‌اند.",
  "reference.entries_not_published": "هنوز منتشر نشده: {titles}.",
  "reference.country_not_found": "کشور پیدا نشد.",
  "content.field_in_use":
    "این فیلد به یک یا چند نوع محتوا متصل است. ابتدا آن را جدا کنید یا به‌جای آن غیرفعالش کنید.",
  "content.field_controls_another":
    "این فیلد تعیین می‌کند {fields} نمایش داده شود یا نه. ابتدا آن وابستگی را بردارید یا آن فیلدها را هم جدا کنید.",
  "content.subfield_key_invalid": 'کلید زیرفیلد نامعتبر "{key}".',
  "content.subfield_key_duplicate": 'کلید زیرفیلد تکراری "{key}".',
  "content.lead_form_slug_unpublished":
    'leadFormSlug "{slug}" باید به یک فرم واقعیِ منتشرشده اشاره کند.',
  "content.sale_rules_have_their_own_endpoint":
    "قوانین فروش از مسیر قوانین فروشِ همان نوع محتوا تغییر می‌کنند که هر قانون را بررسی و تغییر را ثبت می‌کند.",
  "content.inherits_from_not_reference":
    'config.inheritsFrom.fieldKey "{fieldKey}" باید یک فیلد REFERENCE از این نوع باشد.',
  "content.card_field_unknown":
    "config.card.fields فیلد «{fieldKey}» را نام برده که فیلد فعالی از این نوع نیست.",
  "content.card_field_type_not_allowed":
    "config.card.fields: «{fieldKey}» تصویر، گروه، آلبوم، طبقه‌بندی یا متن غنی است و کارت آن را نمی‌آورد.",
  "content.card_field_not_public":
    "config.card.fields: «{fieldKey}» مجوز خواندن دارد یا فقط برای اعضاست، و کارت را همه می‌خوانند.",
  "content.breadcrumb_parent_not_reference":
    'config.breadcrumbParentField "{fieldKey}" باید یک فیلد REFERENCE از این نوع باشد.',
  "content.spec_form_key_unknown":
    'config.specFormKey "{key}" باید به یک فرم مشخصات فعال واقعی اشاره کند.',
  "content.case_form_slug_unpublished":
    'config.case.formSlug "{slug}" باید به یک فرم منتشرشده اشاره کند.',
  "content.reverse_relation_unknown_type":
    'رابطهٔ معکوس "{relation}" به نوع محتوای ناشناخته "{type}" اشاره می‌کند.',
  "content.reverse_relation_not_reference":
    'رابطهٔ معکوس "{relation}": "{field}" یک فیلد REFERENCE از "{type}" نیست.',
  "reference.has_incoming":
    "این ورودی توسط {count} ورودی دیگر ارجاع شده است. ابتدا آن ارجاع‌ها را حذف کنید.",
  "content.field_item_fields_invalid": "مجموعهٔ فیلدهای آیتم باید یک فهرست از فیلدها باشد.",
  "content.item_field_has_values":
    "حذف «{field}» مقادیر {count} آیتم را دور می‌ریزد. برای ادامه `force` بفرستید.",
  "content.option_has_values":
    "حذف {options} باعث می‌شود {count} ورودی گزینه‌ای را نگه دارند که این فیلد دیگر ارائه نمی‌کند. " +
    "برای حذف `force` بفرستید؛ ورودی‌ها همان مقدار را نگه می‌دارند.",
  "content.field_key_has_values":
    "تغییر نام «{key}» باعث می‌شود مقادیر {count} ورودی زیر نشانی‌ای بماند که هیچ تعریفی آن را " +
    "ادعا نمی‌کند. برای تغییر نام و انتقال همان مقادیر، `force` بفرستید.",
  "content.field_widen_with_rename":
    "تغییر همزمان نوع و کلید، دو مهاجرت روی یک داده است و ترتیب آن را ما نباید انتخاب کنیم. یکی‌یکی انجام دهید: {key}.",
  "content.field_type_has_values":
    "تغییر نوع «{key}» باعث می‌شود مقادیر {count} ورودی زیر نوعی بماند که نمی‌تواند آن‌ها را " +
    "بخواند و تبدیل امنی وجود ندارد. به‌جای آن این فیلد را غیرفعال کنید و فیلد دیگری تعریف کنید.",

  // M66 T66.4 (#433)
  "saved_search.not_found":
    "\u0686\u0646\u06cc\u0646 \u062c\u0633\u062a\u062c\u0648\u06cc \u0630\u062e\u06cc\u0631\u0647\u200c\u0634\u062f\u0647\u200c\u0627\u06cc \u0648\u062c\u0648\u062f \u0646\u062f\u0627\u0631\u062f.",
  "saved_search.name_invalid":
    "\u0628\u0631\u0627\u06cc \u062c\u0633\u062a\u062c\u0648 \u06cc\u06a9 \u0646\u0627\u0645 \u062a\u0627 \u06f8\u06f0 \u0646\u0648\u06cc\u0633\u0647 \u0627\u0646\u062a\u062e\u0627\u0628 \u06a9\u0646\u06cc\u062f.",
  "saved_search.limit_reached":
    "\u062d\u062f\u0627\u06a9\u062b\u0631 {limit} \u062c\u0633\u062a\u062c\u0648 \u0645\u06cc\u200c\u062a\u0648\u0627\u0646\u06cc\u062f \u0630\u062e\u06cc\u0631\u0647 \u06a9\u0646\u06cc\u062f. \u0628\u0631\u0627\u06cc \u0627\u0641\u0632\u0648\u062f\u0646 \u06cc\u06a9\u06cc \u062f\u06cc\u06af\u0631\u060c \u06cc\u06a9\u06cc \u0631\u0627 \u062d\u0630\u0641 \u06a9\u0646\u06cc\u062f.",
};
