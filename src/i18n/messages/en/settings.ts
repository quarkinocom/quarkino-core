/** English catalog — settings (M27 T27.9 batch D). */
export const enSettings: Readonly<Record<string, string>> = {
  "settings.setting_not_found": "Setting not found.",
  "settings.key_belongs_to_its_group":
    "That key is declared in the {group} group, and cannot be moved to a group guarded by another permission.",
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
