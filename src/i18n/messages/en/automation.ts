/**
 * English catalog — machine translation and the model providers (M45).
 *
 * The key PREFIXES follow the noun they belong to (`automation.`,
 * `translation_job.`). The milestone's duplication and assist keys are
 * content's, in `src/modules/content/messages/en/automation.ts` (M72 T72.6):
 * a namespace has one owner.
 */
export const enAutomation: Readonly<Record<string, string>> = {
  // --- the provider seam and its controls (T45.2a, T45.3d) ------------------
  "automation.provider_wrong_purpose":
    'The provider "{provider}" is not registered for {purpose}. It is registered for: {purposes}. Pick a provider that serves this purpose, or configure this one under the purpose it supports.',
  "automation.provider_cannot_translate":
    "The configured provider cannot translate. Point this route at a translation provider.",
  "automation.provider_unknown": 'No model provider named "{provider}" is registered.',
  "automation.provider_not_found": "That model provider configuration was not found.",
  // The key addresses the configuration everywhere else in the instance, so a
  // second row holding it is not a variant — it is an ambiguous address. 409
  // rather than the 500 the raw constraint error produced (#977's census).
  "automation.provider_key_exists":
    'A model provider configuration with the key "{key}" already exists.',
  "automation.provider_incomplete":
    "A provider configuration needs a key, a name, an adapter and a purpose.",
  "automation.provider_credentials_missing":
    "This provider cannot be enabled until every credential it needs is set: {fields}.",
  "automation.not_configured":
    "No model provider is configured for {purpose}, so there is nothing to send this to.",
  "automation.provider_failed":
    "The model provider could not complete the request ({errorClass}). Nothing was changed. Try again, or check the provider's configuration.",
  "automation.run_exceeds_hourly_limit":
    "This run needs {needed} model calls and only {remaining} are left in the hourly allowance. Start a smaller run, or wait for the hour to pass.",
  "automation.disabled":
    "Content automation is switched off for this instance. Nothing is sent to a model provider while it is.",
  "automation.rate_limited":
    "Too many model requests in the last hour. Wait, or ask an administrator to raise the limit.",
  // --- the translation job (T45.2c) -----------------------------------------
  "automation.providers_are_the_instances":
    "Model vendors serve the whole instance. Only an operator acting for the instance may read or change them.",
  "translation_job.already_active":
    "A translation into {locales} is already queued or running for this page. Wait for it to finish.",
  "translation_job.no_targets":
    "There is no locale to translate into — every enabled language already has a version, or none is enabled.",
  "translation_job.not_found": "That translation job was not found.",
  "translation_job.nothing_translated_yet":
    "Nothing has been translated yet, so nothing can be stale. Send the request without `staleOnly` to make the first version.",
  "translation_job.published_needs_publish":
    "A page in one of these languages is on the site, and rewriting it takes it off until it is reviewed. Ask somebody who may publish.",
  "translation_job.nothing_stale":
    "Nothing has gone stale — every machine-written field was made from the source as it stands.",
};
