/**
 * English catalog — content's side of M45 and M61: duplicating an entry, the
 * assist actions, and the review a machine-written entry needs before it is
 * published.
 *
 * Moved from the kernel's `automation.ts` and `glossary.ts` (M72 T72.6): the
 * `entry.` and `assist.` namespaces are content's, and a namespace has one
 * owner.
 */
export const enContentAutomation: Readonly<Record<string, string>> = {
  // --- duplication (T45.1) --------------------------------------------------
  "entry.duplicate_too_deep":
    "This entry has descendants more than {depth} levels deep. Duplicate a smaller part of the tree — a partial copy would look complete and would not be.",
  "entry.duplicate_count_out_of_range": "Ask for between 1 and {max} copies.",
  "entry.duplicate_scope_invalid":
    "The copy scope names something that is not a concern of a duplicate, or gives it a value that is not yes or no.",
  "entry.machine_output_needs_human":
    "This entry carries machine-written fields, so it can only be published by a person who has reviewed them.",
  // --- the assist actions (T45.3) -------------------------------------------
  "assist.action_label.draft_description": "Draft a description",
  "assist.action_description.draft_description":
    "Turns the facts already on the entry into a first draft of its description.",
  "assist.action_label.summarise_excerpt": "Summarise into an excerpt",
  "assist.action_description.summarise_excerpt":
    "Shortens the text into a listing excerpt, and adds nothing to it.",
  "assist.action_label.propose_alt_text": "Propose alt text",
  "assist.action_description.propose_alt_text":
    "Suggests an image's alt text from the entry around it. It does not see the picture.",
  "assist.action_label.describe_image": "Describe an image for alt text",
  "assist.action_description.describe_image":
    "Suggests alt text by showing the picture itself to an AI provider. A private image is refused.",
  "assist.action_label.propose_seo": "Propose an SEO title and description",
  "assist.action_description.propose_seo":
    "Writes the title and description for search engines from the entry's own text.",
  "assist.action_label.suggest_terms": "Suggest taxonomy terms",
  "assist.action_description.suggest_terms":
    "Proposes which of the existing terms apply. It never makes one up.",
  "assist.action_unknown": "There is no assist action by that name.",
  "assist.published_needs_publish":
    "This page is on the site, and an accepted answer takes it off until it is reviewed. Ask somebody who may publish.",
  "assist.value_required":
    "This action needs a value to keep. Only alt text may be left empty (decorative).",
  "assist.suggested_term_unknown": "The suggestion names a term that does not exist: {name}.",
  "assist.provider_cannot_generate":
    "The configured provider cannot generate — it is a translation adapter. Configure a generation provider for the assist purpose.",
  // --- alt text from the image itself (M61 T61.8) ---------------------------
  "assist.asset_required": "This action describes an image — name the asset to describe.",
  "assist.asset_not_applicable": "This action works from the entry's text and takes no asset.",
  "assist.asset_not_image": "Only an image asset can be described.",
  "assist.private_asset":
    "This asset is private and is never sent to a provider. Describing it means writing the alt text yourself.",
  "assist.asset_too_large": "This image is too large to send for description.",
  "assist.image_description_disabled":
    "Describing images is switched off for this instance. Enabling it sends the image itself to the configured vision vendor.",
  "assist.provider_cannot_describe":
    "The configured provider cannot describe images. Configure a vision provider for the vision purpose.",
  // --- translation review (T61.7) ------------------------------------------
  "entry.needs_review":
    "This entry contains machine-translated text that has not been reviewed. Approve it in the translation review queue first.",
};
