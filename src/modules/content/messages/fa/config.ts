/** Persian catalog — content-type config validation (M27 T27.9 batch D). */
export const faConfig: Readonly<Record<string, string>> = {
  "config.config_must_be_an_object": "`config` باید یک شیء باشد.",
  "config.config_reverserelations_must_be_an_array": "config.reverseRelations باید یک آرایه باشد.",
  "config.config_inheritsfrom_must_be_an_object":
    'config.inheritsFrom باید یک شیء با کلید "fieldKey" یا `null` باشد.',
  "config.config_engagement_must_be_an_object": "config.engagement باید شیئی از کلیدهای بولی باشد.",
  "config.engagement_flag_not_boolean": "config.engagement.{key} باید `true` یا `false` باشد.",
  "config.engagement_negative_needs_reactions":
    "وقتی واکنش‌ها خاموش است، واکنش منفی معنایی ندارد. ابتدا واکنش‌ها را روشن کنید.",
  "config.config_hierarchy_must_be_an_object": "config.hierarchy باید یک شیء باشد.",
  "config.hierarchy_enabled_not_boolean": "config.hierarchy.enabled باید `true` یا `false` باشد.",
  "config.hierarchy_max_depth_out_of_range": "تعداد سطح‌ها باید عددی صحیح بین ۱ و ۲۰ باشد.",
  "config.hierarchy_composed_urls_not_boolean":
    "config.hierarchy.composedUrls باید `true` یا `false` باشد.",
  "config.hierarchy_urls_need_hierarchy":
    "وقتی سلسله‌مراتب خاموش است نشانی‌ها از روی درخت ساخته نمی‌شوند. ابتدا سلسله‌مراتب را روشن کنید.",
  "config.auto_short_link_not_boolean": "config.autoShortLink باید `true` یا `false` باشد.",
  "config.card_must_be_an_object": 'config.card باید یک شیء با فهرست "fields" باشد.',
  "config.card_too_many_fields": "کارت حداکثر {max} فیلد را نشان می‌دهد. چند فیلد را بردارید.",
  "config.card_field_invalid_key":
    "config.card.fields[{i}] باید کلید یک فیلد باشد: حروف کوچک لاتین، رقم و _.",
  "config.card_field_duplicate": "«{key}» دو بار روی کارت است. یکی را بردارید.",
  "config.path_pattern_not_a_pattern":
    "نشانی صفحه باید مسیری حداکثر ۲۰۰ نویسه باشد که با / شروع شود و فاصله، ?، # یا % نداشته باشد.",
  "config.path_pattern_unknown_placeholder":
    "نشانی صفحه فقط می‌تواند دو جانشین `slug` و `key` (کلید نوع) را درون آکولاد داشته باشد.",
  "config.path_pattern_slug_last":
    "نشانی صفحه باید با جانشین `slug`، تنها پس از آخرین اسلش، تمام شود و آن را یک بار به کار ببرد، تا هر نشانی به نوشتهٔ خودش برگردد.",
  "config.path_pattern_with_composed_urls":
    "این نوع نشانی‌هایش را از روی درخت می‌سازد، پس نمی‌تواند نشانی صفحهٔ جداگانه هم داشته باشد: هر نوشته دو نشانی پیدا می‌کرد. یکی را بردارید.",
  "config.config_layout_must_be_an_object": 'config.layout باید یک شیء با کلید "enabled" باشد.',
  "config.config_ugc_must_be_an_object": "config.ugc باید یک شیء باشد.",
  "config.config_ugc_maxdepth_must_be_an": "پاسخ‌ها می‌توانند از ۱ تا ۵ سطح تودرتو شوند.",
  "config.config_ugc_rating_must_be_an": "config.ugc.rating باید یک شیء باشد.",
  "config.config_ugc_rating_scale_must_be": "مقیاس امتیاز باید عددی صحیح و دست‌کم ۲ باشد.",
  "config.config_ugc_fields_must_be_an": "config.ugc.fields باید یک شیء باشد.",
  "config.config_ugc_attachmentmime_must_be_an":
    "config.ugc.attachmentMime باید آرایه‌ای از رشته‌ها باشد.",
  "config.config_ugc_editwindowminutes_must_be_a":
    "مهلت ویرایش باید عددی صحیح به دقیقه، صفر یا بیشتر، باشد.",
  "config.config_ugc_notify_must_be_an": "config.ugc.notify باید آرایه‌ای از رشته‌ها باشد.",
  "config.config_case_must_be_an_object": "config.case باید یک شیء باشد.",
  "config.config_case_statuses_must_be_a": "پرونده دست‌کم به یک وضعیت نیاز دارد.",
  "config.config_case_label_must_be_a": "config.case.label باید یک رشته باشد.",
  "config.config_case_awaitscustomerstatuses_must_be_an":
    "config.case.awaitsCustomerStatuses باید آرایه‌ای از کلیدهای وضعیت باشد.",
  "config.case_awaits_customer_status_unknown":
    "«{status}» منتظر مشتری نشان شده ولی در فهرست وضعیت‌ها نیست.",
  "config.config_case_terminalstatuses_must_be_an":
    "config.case.terminalStatuses باید یک آرایه باشد.",
  "config.config_case_transitions_must_be_an": "config.case.transitions باید یک شیء باشد.",
  "config.config_case_requireddoctypes_must_be_an":
    "config.case.requiredDocTypes باید یک آرایه باشد.",
  "config.config_case_guesttracking_must_be_a": "config.case.guestTracking باید یک بولی باشد.",
  "config.ugc_moderation_enum": 'config.ugc.moderation باید "auto" یا "manual" باشد.',
  "config.ugc_field_text_not_off": "متن را نمی‌توان خاموش کرد: نظر همان متن است.",
  // پیام‌های پویا (درون‌ریزی‌شده) اعتبارسنجی config (M27 T27.9b).
  "config.field_required": "اینجا یک مقدار کم است.",
  "config.reverse_relation_not_object": "config.reverseRelations[{i}] باید یک شیء باشد.",
  "config.reverse_relation_invalid_key":
    "«{key}» نمی‌تواند کلید رابطهٔ معکوس باشد. حروف کوچک لاتین، رقم و خط تیره یا زیرخط به کار ببرید.",
  "config.reverse_relation_duplicate_key":
    "دو رابطهٔ معکوس کلید «{key}» را دارند. یکی را تغییر دهید.",
  "config.reverse_relation_label_not_string":
    "config.reverseRelations[{i}].label باید یک رشته باشد.",
  "config.spec_form_key_invalid": "«{key}» کلید یک فرم مشخصات نیست. یکی را از فهرست انتخاب کنید.",
  "config.ugc_flag_not_boolean": "config.ugc.{key} باید یک بولی باشد.",
  "config.ugc_field_unknown": "config.ugc.fields فیلد ناشناختهٔ «{key}» دارد.",
  "config.ugc_field_invalid_value":
    'config.ugc.fields.{key} باید "off"، "optional" یا "required" باشد.',
  "config.case_status_invalid": "«{status}» نمی‌تواند کلید یک وضعیت باشد.",
  "config.case_status_duplicate": "وضعیت «{status}» دو بار در فهرست آمده است.",
  "config.case_initial_status_unknown": "وضعیت آغازین، «{status}»، در فهرست وضعیت‌ها نیست.",
  "config.case_form_slug_invalid": "«{slug}» یک فرم نیست. یکی را از فهرست انتخاب کنید.",
  "config.case_terminal_status_unknown": "وضعیت پایانی «{status}» در فهرست وضعیت‌ها نیست.",
  "config.case_transition_unknown_from":
    "برای «{status}» جابه‌جایی تعریف شده ولی در فهرست وضعیت‌ها نیست.",
  "config.case_transition_not_array": 'config.case.transitions["{status}"] باید یک آرایه باشد.',
  "config.case_transition_unknown_to":
    "از «{from}» می‌توان به «{status}» رفت، ولی این در فهرست وضعیت‌ها نیست.",
  "config.case_doc_type_not_object": "config.case.requiredDocTypes[{i}] باید یک شیء باشد.",
  "config.case_doc_type_invalid_key": "«{key}» نمی‌تواند کلید یک مدرک لازم باشد.",
  "config.case_doc_type_duplicate": "مدرک لازم «{key}» دو بار در فهرست آمده است.",
  "config.config_sale_must_be_an_object": "config.sale باید یک آبجکت باشد.",
  "config.config_sale_values_must_be_an_object": "config.sale.values باید یک آبجکت باشد.",
  "config.sale_enabled_not_boolean": "config.sale.enabled باید بولین باشد.",
  "config.sale_invalid_key": "کلید قانون «{key}» در config.sale.values نامعتبر است.",
  "config.sale_invalid_value":
    "مقدار config.sale.values[«{key}»] باید رشته، عدد، بولین، فهرست رشته یا `null` باشد.",
};
