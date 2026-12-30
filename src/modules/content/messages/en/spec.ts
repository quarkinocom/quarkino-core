/** English catalog — specs (M27 T27.9 batch D). */
export const enSpec: Readonly<Record<string, string>> = {
  "spec.forms_are_the_instances":
    "Spec forms, with their groups and keys, are shared by every organisation, so only the instance's own team, or somebody whose permission covers every organisation, can create, change, reorder, translate or delete them.",
  "spec.no_spec_form_applies_to_this": "No spec form applies to this entry.",
  "spec.provide_at_least_one_slug_to": "Provide at least one slug to compare.",
  "spec.no_comparable_published_entries_found": "No comparable published entries found.",
  "spec.spec_form_not_found": "Spec form not found.",
  "spec.spec_group_not_found": "Spec group not found.",
  "spec.spec_key_not_found": "Spec key not found.",
  "spec.config_min_must_be_config_max": "The minimum must not be greater than the maximum.",
  "spec.config_maxlength_must_be_a_positive":
    "The longest length must be a whole number above zero.",
  "spec.a_spec_form_with_that_key": "A spec form with that key already exists.",
  "spec.all_ids_must_be_groups_of":
    "A new order must list every group of this form, each exactly once.",
  "spec.a_select_multiselect_key_requires_at":
    "A SELECT/MULTISELECT key requires at least one option.",
  "spec.subfield_has_values":
    'Removing "{field}" would leave {count} stored item(s) holding an answer nothing declares any ' +
    "more. Clear it from those entries first.",
  "spec.option_has_values":
    "Removing {options} would leave {count} stored value(s) holding an option this key no longer " +
    "offers — the entries would render it publicly and could no longer be saved. Clear it from " +
    "those entries first.",
  "spec.a_key_with_that_machine_key": "A key with that machine key already exists in this group.",
  "spec.all_ids_must_be_keys_of":
    "A new order must list every key of this group, each exactly once.",
  "spec.values_invalid": "Some spec values need your attention.",
  // Dynamic (interpolated) spec messages (M27 T27.9b).
  "spec.value_key_not_in_form": "Value references a key not in the resolved form: {keyId}.",
  "spec.disabled_group_unknown":
    "A spec group you switched off here is no longer part of this product's form. Reload the page and try again.",
  "spec.disabled_key_unknown":
    "A spec you switched off here is no longer part of this product's form. Reload the page and try again.",
  "spec.value_for_disabled_key":
    "The request both answers and disables key {keyId}. Send one or the other — the stored state " +
    "can only hold one of them.",
  "spec.compare_too_many": "Compare at most {max} entries at once.",
  // Option-label translations may only relabel existing option values (T28.7).
  "spec.option_label_unknown_value":
    "Option label references a value that is not one of this key's options: {value}.",
  "spec.group_requires_subfield": "A grouped spec row needs at least one field.",
  "spec.group_too_deep": "Spec rows cannot be nested this deeply.",
  "spec.subfield_key_invalid":
    'The field key "{key}" must be lower-case letters, digits and underscores.',
  "spec.subfield_key_duplicate": 'Two fields share the key "{key}".',
};
