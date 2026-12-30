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
  // --- the adapters, what they ask for, and trying one (#367) ---------------
  "automation.provider_settings_missing":
    "This provider cannot be enabled until every setting it needs is given: {fields}.",
  "automation.adapter.openai_compatible":
    "OpenAI-compatible service (OpenAI, OpenRouter and others)",
  "automation.adapter.http_json": "An endpoint that speaks Quarkino's own JSON",
  "automation.adapter.echo": "Echo, for development: sends nothing and marks the text",
  "automation.credential.apiKey": "API key",
  "automation.field.base_url": "API address",
  "automation.field_hint.base_url":
    "The address the service's documentation gives for its API, such as https://openrouter.ai/api/v1 or https://api.openai.com/v1.",
  "automation.field_shape.web_address":
    "A web address that starts with http:// or https://, with nothing after its path.",
  "automation.field.endpoint": "Endpoint address",
  "automation.field_hint.endpoint": "The full address every request is sent to.",
  "automation.field.model": "Model",
  "automation.field_hint.model":
    "The model's name as the service writes it. Describing images needs a model that can see them.",
  "automation.field_hint.model_optional":
    "Sent with every request, for an endpoint that serves more than one.",
  "automation.field.timeout": "Longest wait, in milliseconds",
  "automation.field_hint.timeout":
    "How long to wait for an answer before the request counts as failed.",
  "automation.field.price_per_million": "Price per million units, in minor units",
  "automation.field_hint.price_per_million":
    "What the service charges for a million of the units it reports, usually tokens, in the smallest unit of the currency usage is recorded in. One price covers what is sent and what comes back. Without it usage is recorded and its cost is zero.",
  "automation.verify_blocked_no_provider":
    "The adapter this configuration names is not on this instance, so nothing was sent.",
  "automation.verify_blocked_credentials_missing":
    "A credential this service needs is not set, so nothing was sent.",
  "automation.verify_blocked_settings_missing":
    "A setting this service needs is missing or not valid, so nothing was sent.",
  "automation.verify_blocked_feature_off":
    "Content automation is switched off for this instance, so nothing was sent.",
  "automation.verify_blocked_rate_limited":
    "The hourly allowance of model requests is used up, so nothing was sent. Wait, or ask an administrator to raise the limit.",
  "automation.verify_failed_auth":
    "The service refused the key. Check the key, and that it may use this model.",
  "automation.verify_failed_connection": "The service could not be reached. Check the address.",
  "automation.verify_failed_timeout": "The service did not answer in time.",
  "automation.verify_failed_refused":
    "The request was refused. Check the address and the model's name, and that the address is a public one.",
  "automation.verify_failed_rate_limited":
    "The service says there have been too many requests, or that the account has no credit left.",
  "automation.verify_failed_unavailable":
    "The service answered that it has a problem of its own. Try again later.",
  "automation.verify_failed_unusable_answer":
    "Something answered, and not in the form expected. Check the address, and that the model suits this purpose.",
  "automation.verify_failed_unknown":
    "The test failed for a reason that was not recognised. The log has it under the correlation id.",
  // --- the translation job (T45.2c) -----------------------------------------
  "automation.providers_are_the_instances":
    "Model vendors serve the whole instance. Only an operator acting for the instance may read or change them.",
  "translation_job.already_active":
    "A translation into {locales} is already queued or running for this page. Wait for it to finish.",
  "translation_job.no_targets":
    "There is no locale to translate into — every enabled language already has a version, or none is enabled.",
  "translation_job.not_found": "That translation job was not found.",
  "translation_job.nothing_translated_yet":
    "Nothing has been translated yet, so nothing can be out of date. Translate the whole page to make the first version.",
  "translation_job.published_needs_publish":
    "A page in one of these languages is on the site, and rewriting it takes it off until it is reviewed. Ask somebody who may publish.",
  "translation_job.nothing_stale":
    "Nothing has gone stale — every machine-written field was made from the source as it stands.",
};
