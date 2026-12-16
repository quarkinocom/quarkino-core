/**
 * English catalog — AJV request-validation field messages (M27 T27.5). Keyed by
 * `validation.<keyword>`; the error handler maps each AJV error's `keyword` to
 * one of these and interpolates the relevant params ({limit}/{type}/{allowed}/
 * {format}). Field LABELS stay a frontend concern — the backend returns the
 * machine field path plus a localized reason.
 */
export const enValidation: Readonly<Record<string, string>> = {
  "validation.required": "This field is required.",
  "validation.type": "Must be of type {type}.",
  "validation.minLength": "Must be at least {limit} character(s).",
  "validation.maxLength": "Must be at most {limit} character(s).",
  "validation.minItems": "Must have at least {limit} item(s).",
  "validation.maxItems": "Must have at most {limit} item(s).",
  "validation.minimum": "Must be at least {limit}.",
  "validation.maximum": "Must be at most {limit}.",
  "validation.enum": "Must be one of: {allowed}.",
  "validation.pattern": "Has an invalid format.",
  "validation.format": "Must be a valid {format}.",
  "validation.additionalProperties": "Unknown field.",
  "validation.invalid": "Invalid value.",
  // Domain-level "some fields need attention" (thrown as ValidationError with a
  // per-field map in `details.fields`, not from AJV request validation).
  "validation.failed": "Some fields need your attention.",
  // A credential name in a plaintext config blob (#906). Cross-domain: shipping
  // carriers, payment methods and automation providers all store one.
  "validation.credential_in_plaintext_settings":
    "Settings are stored and shown in plain text, so a credential does not belong there. Move {fields} to the credentials field, which is encrypted and never read back.",
  // A config field the instance writes for itself (M81 review A2): a bot's
  // webhook secret, made by `chat:webhook:set`.
  "validation.system_owned": "Set by the system; it cannot be written here.",
};
