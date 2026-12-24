/**
 * English catalog — profile field definitions (M35 T34.5a).
 *
 * The DEFINITIONS' own refusals. What a VALUE may be is answered by the shared
 * `field.*` catalog, because a profile field is validated by the same registry
 * every other surface uses — which is the point of the milestone.
 */
export const enProfileField: Readonly<Record<string, string>> = {
  "profile_field.not_found": "That profile field does not exist.",
  "profile_field.key_taken": 'A profile field with the key "{key}" already exists.',
  "profile_field.value_taken": "Someone else has already given that {label}.",
  "profile_field.existing_values_collide":
    "Two or more accounts already share a {label}, so it cannot be made unique yet.",
  "profile_field.still_answered":
    "{count} account(s) still answer {label}. Retire it instead, which keeps their answers.",
  "profile_field.config_invalid": "This field's settings must be an object.",
  "profile_field.config_not_supported": 'A "{type}" field takes no extra settings.',
  "profile_field.pattern_invalid":
    "A pattern must be a valid regular expression of at most 200 characters, and only a text or long-text field takes one.",
  "profile_field.checksum_invalid":
    "A checksum must be one of {algorithms}, and only a text or long-text field takes one.",
  "profile_field.config_invalid_at": "This field's settings are not valid at {at}.",
  "profile_field.config_presentation_key":
    "A field's settings describe what it asks, not how it looks. Remove: {keys}.",
  "profile_field.not_asked": "That question was not asked of this account.",
  "profile_field.unknown_role": 'There is no role with the id "{id}".',
};
