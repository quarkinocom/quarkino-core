/** The module's words in English: the baseline every other locale mirrors key for key. */
export const en = {
  "metered_lookup.provider_failed": "The lookup could not be answered. You were not charged.",
  "metered_lookup.provider_missing": "No lookup provider is configured.",
  "metered_lookup.provider_cannot_stream":
    "The configured lookup provider cannot answer in pieces.",
  "metered_lookup.not_found": "That lookup was not found.",
  "metered_lookup.not_running": "That lookup is not being answered any more.",
  "metered_lookup.already_answering":
    "One of your lookups is still being answered. Wait for it, or stop it, before starting another.",
  "metered_lookup.too_many":
    "Too many lookups in a short time. Please wait before starting another.",
  "metered_lookup.retrying": "The answer is being produced again from the start.",
  "metered_lookup.hold_expired": "The lookup was not answered in time. You were not charged.",
  "metered_lookup.kind.fee": "Lookup",
} as const;
