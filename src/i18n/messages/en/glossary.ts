/**
 * English catalog — the glossary and translation economics (M61).
 *
 * One domain file for the milestone's lane, per the parallel-milestone
 * protocol; the key prefix still follows the noun (`glossary.`).
 */
export const enGlossary: Readonly<Record<string, string>> = {
  "glossary.term_invalid": "A glossary term must be between 1 and 200 characters.",
  "glossary.target_locale_not_enabled":
    "A glossary target needs a language this instance has enabled ({locales}).",
  "glossary.term_exists": "This organisation already has a glossary entry for that term.",
  "glossary.not_found": "That glossary entry was not found.",
  "glossary.import_too_large":
    "A glossary import is limited to 500 rows at a time. Split the file and import the parts.",
  // --- suggestion verdicts (T61.4) -----------------------------------------
  "automation.usage_not_found": "That model call was not found among your own.",
  // --- bulk translation (T61.6) --------------------------------------------
  "translation_bulk.too_many":
    "A bulk translation may select at most {max} entries. Split the selection.",
  "translation_bulk.already_running":
    "These entries are being translated already. Wait for that run to end.",
  "translation_bulk.published_needs_publish":
    "No page here can be translated by you: a version is on the site, and rewriting it takes it off until it is reviewed. Ask somebody who may publish.",
  "translation_bulk.nothing_to_do":
    "Every selected entry is already translated into the requested locales. Nothing would be bought.",
  "translation_bulk.providers_unavailable":
    "Every translation provider is currently unavailable. The run was refused rather than queued to fail.",
  "translation_bulk.not_found": "That bulk translation run was not found.",
  "translation_bulk.quote_expired":
    "The price moved between the estimate and this request ({moved}): you were quoted " +
    "{quotedCostMinor} for {quotedUnits} characters and it is now {costMinor} for {units} " +
    "({currencyCode}). Nothing was started. Re-run the estimate and confirm the new figure.",
  "translation_review.nothing_to_review":
    "This entry has no machine-written fields awaiting review.",
};
