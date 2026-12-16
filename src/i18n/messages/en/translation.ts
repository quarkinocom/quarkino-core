/** English catalog — mapping-i18n translation writes (M28 T28.2). */
export const enTranslation: Readonly<Record<string, string>> = {
  "translation.field_not_translatable": '"{field}" is not a translatable field on "{entityType}".',
  "translation.value_too_long": "Translation must be at most {max} characters.",
  "translation.invalid_value": "Translation value must be text.",
  "translation.invalid_labels": "Translation labels must be a map of text values.",
  // Unified admin translation surface (M28 T28.9).
  "translation.entity_type_not_translatable": '"{entityType}" is not a translatable entity type.',
  "translation.entity_not_found": "The entity to translate was not found.",
  "translation.option_value_unknown":
    "Option label references a value that is not a source option: {value}.",
};
