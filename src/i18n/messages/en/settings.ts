/** English catalog — settings (M27 T27.9 batch D). */
export const enSettings: Readonly<Record<string, string>> = {
  "settings.setting_not_found": "Setting not found.",
  "settings.group_cannot_change":
    "A setting stays in the group it was created in: the group decides who may write it. Create a new setting in the other group instead.",
  "settings.locales_not_a_list":
    'The active languages must be a JSON list of language codes, for example ["en", "fa"].',
  "settings.term_path_not_a_pattern":
    "The term path must start with / and contain no spaces, ? or #.",
  "settings.payment_link_path_invalid":
    "The path must start with / and hold the token placeholder once, and no other.",
  "settings.term_path_needs_slug": "The term path must contain the slug placeholder.",
  "settings.term_path_unknown_placeholder":
    "The term path may use only the key and slug placeholders.",
  "settings.locales_empty": "At least one language must stay active.",
  "settings.locales_unknown": "These are not languages this system knows: {codes}.",
  "settings.locales_missing_default":
    "The default language ({locale}) must be one of the active languages. Change the default first.",
  "settings.key_belongs_to_its_group":
    "That key is declared in the {group} group, and only that group holds it.",
  "settings.you_do_not_have_permission_to":
    "You do not have permission to manage that settings group.",
  "settings.a_setting_with_that_key_already": "A setting with that key already exists.",
  "settings.value_out_of_bounds": "That value is not accepted: it {problem}.",
  "settings.image_asset_not_found": "Referenced image asset not found.",
  "settings.only_the_instance_may_define_settings":
    "Only the instance may define settings. An organization may change a value, not what a setting is.",
  "settings.this_setting_belongs_to_the_instance":
    "This setting belongs to the instance and cannot be overridden by an organization.",
  "settings.there_is_no_override_at_the_instance":
    "There is nothing to clear: this is the instance's own value.",
  "settings.this_organization_has_no_override":
    "This organization has not overridden that setting.",
  "settings.this_setting_holds_a_secret":
    "This setting holds a secret and can never be published to anonymous callers.",
  "settings.this_setting_is_not_on_the_public":
    "This setting is not on the list of keys that may be published to anonymous callers.",
  "settings.a_value_is_required": "A value is required.",
  "clients.invalid_versions":
    "Line {line} of the client versions cannot be read: {problem}. Each line is: id, minimum version, recommended version, store URL.",
};
