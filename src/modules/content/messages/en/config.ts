/** English catalog — content-type config validation (M27 T27.9 batch D). */
export const enConfig: Readonly<Record<string, string>> = {
  "config.config_must_be_an_object": "config must be an object.",
  "config.config_reverserelations_must_be_an_array": "config.reverseRelations must be an array.",
  "config.config_inheritsfrom_must_be_an_object":
    'config.inheritsFrom must be an object with a "fieldKey" key, or null.',
  "config.config_engagement_must_be_an_object":
    "config.engagement must be an object of boolean switches.",
  "config.engagement_flag_not_boolean": "config.engagement.{key} must be true or false.",
  "config.engagement_negative_needs_reactions":
    "config.engagement.negativeReactions has no meaning while reactions are off.",
  "config.config_hierarchy_must_be_an_object": "config.hierarchy must be an object.",
  "config.hierarchy_enabled_not_boolean": "config.hierarchy.enabled must be true or false.",
  "config.hierarchy_max_depth_out_of_range":
    "config.hierarchy.maxDepth must be a whole number between 1 and 20.",
  "config.hierarchy_composed_urls_not_boolean":
    "config.hierarchy.composedUrls must be true or false.",
  "config.hierarchy_urls_need_hierarchy":
    "config.hierarchy.composedUrls has nothing to compose from while the hierarchy is off.",
  "config.auto_short_link_not_boolean": "config.autoShortLink must be true or false.",
  "config.card_must_be_an_object": 'config.card must be an object with a "fields" list.',
  "config.card_too_many_fields": "config.card.fields names at most {max} fields.",
  "config.card_field_invalid_key":
    "config.card.fields[{i}] must be a field key: lower-case letters, digits and _.",
  "config.card_field_duplicate": 'config.card.fields names "{key}" twice.',
  "config.path_pattern_not_a_pattern":
    "config.pathPattern must be a path of at most 200 characters starting with /, with no spaces, ?, # or %.",
  "config.path_pattern_unknown_placeholder":
    "config.pathPattern may use only the slug and key placeholders (key is the type's key).",
  "config.path_pattern_slug_last":
    "config.pathPattern must end with the slug placeholder as its own last segment, and use it once, so a path leads back to its entry.",
  "config.path_pattern_with_composed_urls":
    "config.pathPattern cannot be set on a type whose URLs compose from its hierarchy: an entry would have two addresses.",
  "config.config_layout_must_be_an_object":
    'config.layout must be an object with an "enabled" key.',
  "config.config_ugc_must_be_an_object": "config.ugc must be an object.",
  "config.config_ugc_maxdepth_must_be_an": "config.ugc.maxDepth must be an integer 1..5.",
  "config.config_ugc_rating_must_be_an": "config.ugc.rating must be an object.",
  "config.config_ugc_rating_scale_must_be": "config.ugc.rating.scale must be an integer >= 2.",
  "config.config_ugc_fields_must_be_an": "config.ugc.fields must be an object.",
  "config.config_ugc_attachmentmime_must_be_an":
    "config.ugc.attachmentMime must be an array of strings.",
  "config.config_ugc_editwindowminutes_must_be_a":
    "config.ugc.editWindowMinutes must be a non-negative integer.",
  "config.config_ugc_notify_must_be_an": "config.ugc.notify must be an array of strings.",
  "config.config_case_must_be_an_object": "config.case must be an object.",
  "config.config_case_statuses_must_be_a": "config.case.statuses must be a non-empty array.",
  "config.config_case_label_must_be_a": "config.case.label must be a string.",
  "config.config_case_awaitscustomerstatuses_must_be_an":
    "config.case.awaitsCustomerStatuses must be an array of status keys.",
  "config.case_awaits_customer_status_unknown":
    "config.case.awaitsCustomerStatuses names a status that is not in the status list: {status}.",
  "config.config_case_terminalstatuses_must_be_an":
    "config.case.terminalStatuses must be an array.",
  "config.config_case_transitions_must_be_an": "config.case.transitions must be an object.",
  "config.config_case_requireddoctypes_must_be_an":
    "config.case.requiredDocTypes must be an array.",
  "config.config_case_guesttracking_must_be_a": "config.case.guestTracking must be a boolean.",
  "config.ugc_moderation_enum": 'config.ugc.moderation must be "auto" or "manual".',
  "config.ugc_field_text_not_off": 'config.ugc.fields.text may not be "off".',
  // Dynamic (interpolated) config-validation messages (M27 T27.9b).
  "config.field_required": "{where} is required.",
  "config.reverse_relation_not_object": "config.reverseRelations[{i}] must be an object.",
  "config.reverse_relation_invalid_key":
    'config.reverseRelations[{i}].key "{key}" is not a valid key.',
  "config.reverse_relation_duplicate_key": 'config.reverseRelations has a duplicate key "{key}".',
  "config.reverse_relation_label_not_string":
    "config.reverseRelations[{i}].label must be a string.",
  "config.spec_form_key_invalid": 'config.specFormKey "{key}" is not a valid key.',
  "config.ugc_flag_not_boolean": "config.ugc.{key} must be a boolean.",
  "config.ugc_field_unknown": 'config.ugc.fields has an unknown field "{key}".',
  "config.ugc_field_invalid_value":
    'config.ugc.fields.{key} must be "off", "optional", or "required".',
  "config.case_status_invalid": 'config.case.statuses has an invalid status "{status}".',
  "config.case_status_duplicate": 'config.case.statuses has a duplicate "{status}".',
  "config.case_initial_status_unknown": 'config.case.initialStatus "{status}" is not in statuses.',
  "config.case_form_slug_invalid": 'config.case.formSlug "{slug}" is not a valid key.',
  "config.case_terminal_status_unknown":
    'config.case.terminalStatuses "{status}" is not in statuses.',
  "config.case_transition_unknown_from":
    'config.case.transitions references an unknown status "{status}".',
  "config.case_transition_not_array": 'config.case.transitions["{status}"] must be an array.',
  "config.case_transition_unknown_to":
    'config.case.transitions["{from}"] has an unknown status "{status}".',
  "config.case_doc_type_not_object": "config.case.requiredDocTypes[{i}] must be an object.",
  "config.case_doc_type_invalid_key":
    'config.case.requiredDocTypes[{i}].key "{key}" is not a valid key.',
  "config.case_doc_type_duplicate": 'config.case.requiredDocTypes has a duplicate "{key}".',
  "config.config_sale_must_be_an_object": "config.sale must be an object.",
  "config.config_sale_values_must_be_an_object": "config.sale.values must be an object.",
  "config.sale_enabled_not_boolean": "config.sale.enabled must be a boolean.",
  "config.sale_invalid_key": 'config.sale.values has an invalid rule key "{key}".',
  "config.sale_invalid_value":
    'config.sale.values["{key}"] must be a string, number, boolean, string list or null.',
};
