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
    "Negative reactions mean nothing while reactions are off. Switch reactions on first.",
  "config.config_hierarchy_must_be_an_object": "config.hierarchy must be an object.",
  "config.hierarchy_enabled_not_boolean": "config.hierarchy.enabled must be true or false.",
  "config.hierarchy_max_depth_out_of_range":
    "The number of levels must be a whole number between 1 and 20.",
  "config.hierarchy_composed_urls_not_boolean":
    "config.hierarchy.composedUrls must be true or false.",
  "config.hierarchy_urls_need_hierarchy":
    "Addresses cannot be made from the tree while nesting is off. Switch nesting on first.",
  "config.auto_short_link_not_boolean": "config.autoShortLink must be true or false.",
  "config.card_must_be_an_object": 'config.card must be an object with a "fields" list.',
  "config.card_too_many_fields": "A card shows at most {max} fields. Take some off.",
  "config.card_field_invalid_key":
    "config.card.fields[{i}] must be a field key: lower-case letters, digits and _.",
  "config.card_field_duplicate": "“{key}” is on the card twice. Take one off.",
  "config.path_pattern_not_a_pattern":
    "The page address must be a path of at most 200 characters that starts with /, with no spaces, ?, # or %.",
  "config.path_pattern_unknown_placeholder":
    "The page address may use only two placeholders in braces: slug, and key (the type's key).",
  "config.path_pattern_slug_last":
    "The page address must end with the slug placeholder, alone after the last slash, and use it once, so an address leads back to its entry.",
  "config.path_pattern_with_composed_urls":
    "This type makes its addresses from its tree, so it cannot have a page address of its own as well: an entry would have two. Switch one of them off.",
  "config.config_layout_must_be_an_object":
    'config.layout must be an object with an "enabled" key.',
  "config.config_ugc_must_be_an_object": "config.ugc must be an object.",
  "config.config_ugc_maxdepth_must_be_an": "Replies can nest from 1 to 5 levels deep.",
  "config.config_ugc_rating_must_be_an": "config.ugc.rating must be an object.",
  "config.config_ugc_rating_scale_must_be":
    "The rating scale must be a whole number of at least 2.",
  "config.config_ugc_fields_must_be_an": "config.ugc.fields must be an object.",
  "config.config_ugc_attachmentmime_must_be_an":
    "config.ugc.attachmentMime must be an array of strings.",
  "config.config_ugc_editwindowminutes_must_be_a":
    "The time allowed for editing is a whole number of minutes, zero or more.",
  "config.config_ugc_notify_must_be_an": "config.ugc.notify must be an array of strings.",
  "config.config_case_must_be_an_object": "config.case must be an object.",
  "config.config_case_statuses_must_be_a": "A case needs at least one status.",
  "config.config_case_label_must_be_a": "config.case.label must be a string.",
  "config.config_case_awaitscustomerstatuses_must_be_an":
    "config.case.awaitsCustomerStatuses must be an array of status keys.",
  "config.case_awaits_customer_status_unknown":
    "“{status}” is marked as waiting for the customer and is not one of the statuses.",
  "config.config_case_terminalstatuses_must_be_an":
    "config.case.terminalStatuses must be an array.",
  "config.config_case_transitions_must_be_an": "config.case.transitions must be an object.",
  "config.config_case_requireddoctypes_must_be_an":
    "config.case.requiredDocTypes must be an array.",
  "config.config_case_guesttracking_must_be_a": "config.case.guestTracking must be a boolean.",
  "config.ugc_moderation_enum": 'config.ugc.moderation must be "auto" or "manual".',
  "config.ugc_field_text_not_off": "The text cannot be switched off: a comment is its text.",
  // Dynamic (interpolated) config-validation messages (M27 T27.9b).
  "config.field_required": "A value is missing here.",
  "config.reverse_relation_not_object": "config.reverseRelations[{i}] must be an object.",
  "config.reverse_relation_invalid_key":
    "“{key}” cannot be the key of a reverse relation. Use lower-case letters, digits and hyphens or underscores.",
  "config.reverse_relation_duplicate_key":
    "Two reverse relations have the key “{key}”. Change one of them.",
  "config.reverse_relation_label_not_string":
    "config.reverseRelations[{i}].label must be a string.",
  "config.spec_form_key_invalid":
    "“{key}” is not the key of a spec form. Choose one from the list.",
  "config.ugc_flag_not_boolean": "config.ugc.{key} must be a boolean.",
  "config.ugc_field_unknown": 'config.ugc.fields has an unknown field "{key}".',
  "config.ugc_field_invalid_value":
    'config.ugc.fields.{key} must be "off", "optional", or "required".',
  "config.case_status_invalid": "“{status}” cannot be the key of a status.",
  "config.case_status_duplicate": "The status “{status}” is in the list twice.",
  "config.case_initial_status_unknown": "The first status, “{status}”, is not one of the statuses.",
  "config.case_form_slug_invalid": "“{slug}” is not a form. Choose one from the list.",
  "config.case_terminal_status_unknown": "The final status “{status}” is not one of the statuses.",
  "config.case_transition_unknown_from":
    "There is a move out of “{status}”, which is not one of the statuses.",
  "config.case_transition_not_array": 'config.case.transitions["{status}"] must be an array.',
  "config.case_transition_unknown_to":
    "“{from}” can move to “{status}”, which is not one of the statuses.",
  "config.case_doc_type_not_object": "config.case.requiredDocTypes[{i}] must be an object.",
  "config.case_doc_type_invalid_key": "“{key}” cannot be the key of a required document.",
  "config.case_doc_type_duplicate": "The required document “{key}” is in the list twice.",
  "config.config_sale_must_be_an_object": "config.sale must be an object.",
  "config.config_sale_values_must_be_an_object": "config.sale.values must be an object.",
  "config.sale_enabled_not_boolean": "config.sale.enabled must be a boolean.",
  "config.sale_invalid_key": 'config.sale.values has an invalid rule key "{key}".',
  "config.sale_invalid_value":
    'config.sale.values["{key}"] must be a string, number, boolean, string list or null.',
};
