/** English catalog — an operator's overrides of the system's messages (#20 D14, ADR D-012 C). */
export const enMessageOverride: Readonly<Record<string, string>> = {
  "message_override.unknown_locale": '"{locale}" is not a language this instance knows.',
  "message_override.unknown_key": 'There is no system message "{key}".',
  "message_override.not_found": 'The message "{key}" has no override in {locale}.',
  "message_override.blank": "The message cannot be empty.",
  "message_override.too_long": "The message can be at most {max} characters long.",
  "message_override.placeholders":
    "The message must carry exactly these placeholders, each in braces: {expected}. It has: {given}.",
  "message_override.markup": "The message cannot contain < or >.",
  "message_override.limit":
    "This instance already has {max} overrides, the most it can hold. Remove one first.",
  "message_override.instance_only":
    "The system's messages belong to the whole instance. Switch to the instance to see or change them.",
};
