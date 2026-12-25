/** Persian catalog — content-type config validation (M27 T27.9 batch D). */
export const faConfig: Readonly<Record<string, string>> = {
  "config.config_must_be_an_object": "`config` باید یک شیء باشد.",
  "config.config_reverserelations_must_be_an_array": "config.reverseRelations باید یک آرایه باشد.",
  "config.config_inheritsfrom_must_be_an_object":
    'config.inheritsFrom باید یک شیء با کلید "fieldKey" یا `null` باشد.',
  "config.config_engagement_must_be_an_object": "config.engagement باید شیئی از کلیدهای بولی باشد.",
  "config.engagement_flag_not_boolean": "config.engagement.{key} باید `true` یا `false` باشد.",
  "config.engagement_negative_needs_reactions":
    "وقتی واکنش‌ها خاموش است، config.engagement.negativeReactions معنایی ندارد.",
  "config.config_hierarchy_must_be_an_object": "config.hierarchy باید یک شیء باشد.",
  "config.hierarchy_enabled_not_boolean": "config.hierarchy.enabled باید `true` یا `false` باشد.",
  "config.hierarchy_max_depth_out_of_range":
    "config.hierarchy.maxDepth باید عددی صحیح بین ۱ و ۲۰ باشد.",
  "config.hierarchy_composed_urls_not_boolean":
    "config.hierarchy.composedUrls باید `true` یا `false` باشد.",
  "config.hierarchy_urls_need_hierarchy":
    "وقتی سلسله‌مراتب خاموش است، config.hierarchy.composedUrls چیزی برای ساختن ندارد.",
  "config.auto_short_link_not_boolean": "config.autoShortLink باید `true` یا `false` باشد.",
  "config.card_must_be_an_object": 'config.card باید یک شیء با فهرست "fields" باشد.',
  "config.card_too_many_fields": "config.card.fields حداکثر {max} فیلد را نام می‌برد.",
  "config.card_field_invalid_key":
    "config.card.fields[{i}] باید کلید یک فیلد باشد: حروف کوچک لاتین، رقم و _.",
  "config.card_field_duplicate": "config.card.fields فیلد «{key}» را دو بار نام برده است.",
  "config.path_pattern_not_a_pattern":
    "config.pathPattern باید مسیری حداکثر ۲۰۰ نویسه باشد که با / شروع شود و فاصله، ?، # یا % نداشته باشد.",
  "config.path_pattern_unknown_placeholder":
    "config.pathPattern فقط می‌تواند از جانشین‌های `slug` و `key` (کلید نوع) استفاده کند.",
  "config.path_pattern_slug_last":
    "config.pathPattern باید با جانشین `slug` به‌عنوان آخرین بخش خودش تمام شود و آن را یک بار به کار ببرد، تا هر مسیر به مدخل خودش برگردد.",
  "config.path_pattern_with_composed_urls":
    "روی نوعی که نشانی‌هایش از سلسله‌مراتب ساخته می‌شود نمی‌توان config.pathPattern گذاشت: هر مدخل دو نشانی پیدا می‌کرد.",
  "config.config_layout_must_be_an_object": 'config.layout باید یک شیء با کلید "enabled" باشد.',
  "config.config_ugc_must_be_an_object": "config.ugc باید یک شیء باشد.",
  "config.config_ugc_maxdepth_must_be_an": "config.ugc.maxDepth باید یک عدد صحیح ۱ تا ۵ باشد.",
  "config.config_ugc_rating_must_be_an": "config.ugc.rating باید یک شیء باشد.",
  "config.config_ugc_rating_scale_must_be": "config.ugc.rating.scale باید یک عدد صحیح ≥ ۲ باشد.",
  "config.config_ugc_fields_must_be_an": "config.ugc.fields باید یک شیء باشد.",
  "config.config_ugc_attachmentmime_must_be_an":
    "config.ugc.attachmentMime باید آرایه‌ای از رشته‌ها باشد.",
  "config.config_ugc_editwindowminutes_must_be_a":
    "config.ugc.editWindowMinutes باید یک عدد صحیح نامنفی باشد.",
  "config.config_ugc_notify_must_be_an": "config.ugc.notify باید آرایه‌ای از رشته‌ها باشد.",
  "config.config_case_must_be_an_object": "config.case باید یک شیء باشد.",
  "config.config_case_statuses_must_be_a": "config.case.statuses باید یک آرایهٔ ناخالی باشد.",
  "config.config_case_label_must_be_a": "config.case.label باید یک رشته باشد.",
  "config.config_case_awaitscustomerstatuses_must_be_an":
    "config.case.awaitsCustomerStatuses باید آرایه‌ای از کلیدهای وضعیت باشد.",
  "config.case_awaits_customer_status_unknown":
    "config.case.awaitsCustomerStatuses وضعیتی را نام برده که در فهرست وضعیت‌ها نیست: {status}.",
  "config.config_case_terminalstatuses_must_be_an":
    "config.case.terminalStatuses باید یک آرایه باشد.",
  "config.config_case_transitions_must_be_an": "config.case.transitions باید یک شیء باشد.",
  "config.config_case_requireddoctypes_must_be_an":
    "config.case.requiredDocTypes باید یک آرایه باشد.",
  "config.config_case_guesttracking_must_be_a": "config.case.guestTracking باید یک بولی باشد.",
  "config.ugc_moderation_enum": 'config.ugc.moderation باید "auto" یا "manual" باشد.',
  "config.ugc_field_text_not_off": 'config.ugc.fields.text نمی‌تواند "off" باشد.',
  // پیام‌های پویا (درون‌ریزی‌شده) اعتبارسنجی config (M27 T27.9b).
  "config.field_required": "{where} الزامی است.",
  "config.reverse_relation_not_object": "config.reverseRelations[{i}] باید یک شیء باشد.",
  "config.reverse_relation_invalid_key":
    "config.reverseRelations[{i}].key «{key}» یک کلید معتبر نیست.",
  "config.reverse_relation_duplicate_key": "config.reverseRelations کلید تکراری «{key}» دارد.",
  "config.reverse_relation_label_not_string":
    "config.reverseRelations[{i}].label باید یک رشته باشد.",
  "config.spec_form_key_invalid": "config.specFormKey «{key}» یک کلید معتبر نیست.",
  "config.ugc_flag_not_boolean": "config.ugc.{key} باید یک بولی باشد.",
  "config.ugc_field_unknown": "config.ugc.fields فیلد ناشناختهٔ «{key}» دارد.",
  "config.ugc_field_invalid_value":
    'config.ugc.fields.{key} باید "off"، "optional" یا "required" باشد.',
  "config.case_status_invalid": "config.case.statuses وضعیت نامعتبر «{status}» دارد.",
  "config.case_status_duplicate": "config.case.statuses مقدار تکراری «{status}» دارد.",
  "config.case_initial_status_unknown": "config.case.initialStatus «{status}» در `statuses` نیست.",
  "config.case_form_slug_invalid": "config.case.formSlug «{slug}» یک کلید معتبر نیست.",
  "config.case_terminal_status_unknown":
    "config.case.terminalStatuses «{status}» در `statuses` نیست.",
  "config.case_transition_unknown_from":
    "config.case.transitions به وضعیت ناشناختهٔ «{status}» ارجاع می‌دهد.",
  "config.case_transition_not_array": 'config.case.transitions["{status}"] باید یک آرایه باشد.',
  "config.case_transition_unknown_to":
    'config.case.transitions["{from}"] وضعیت ناشناختهٔ «{status}» دارد.',
  "config.case_doc_type_not_object": "config.case.requiredDocTypes[{i}] باید یک شیء باشد.",
  "config.case_doc_type_invalid_key":
    "config.case.requiredDocTypes[{i}].key «{key}» یک کلید معتبر نیست.",
  "config.case_doc_type_duplicate": "config.case.requiredDocTypes مقدار تکراری «{key}» دارد.",
  "config.config_sale_must_be_an_object": "config.sale باید یک آبجکت باشد.",
  "config.config_sale_values_must_be_an_object": "config.sale.values باید یک آبجکت باشد.",
  "config.sale_enabled_not_boolean": "config.sale.enabled باید بولین باشد.",
  "config.sale_invalid_key": "کلید قانون «{key}» در config.sale.values نامعتبر است.",
  "config.sale_invalid_value":
    "مقدار config.sale.values[«{key}»] باید رشته، عدد، بولین، فهرست رشته یا `null` باشد.",
};
