import { defineAssistAction } from "./define.js";
import type { AssistActionDefinition } from "./types.js";

/**
 * The assist actions (M45 T45.3a; `describe_image` M61 T61.8). Not counted in
 * prose: #1013 found the pagination exemption that depends on this list still
 * saying five a wave after the sixth landed here. The array is the count.
 *
 * A closed set, and short on purpose. Each one exists because an editor does it
 * by hand today and it is mechanical: turning structured facts into a sentence,
 * shortening a body, describing a picture from what is around it — or from the
 * picture itself — writing the two SEO strings, guessing which existing terms
 * apply.
 *
 * None of them writes anything. Each returns a SUGGESTION the editor accepts,
 * edits or discards (T45.3c), and an accepted one goes through the ordinary
 * validated write path like anything else somebody typed.
 *
 * The prompts live here, in code, and each is written the same way: say what
 * the output IS, say what it must not contain, and say what to do when the
 * input is thin. A prompt that only says what to write produces confident
 * invention when there is nothing to write from, which on a product page is a
 * false claim about a physical object.
 */
export const assistActions: AssistActionDefinition[] = [
  defineAssistAction({
    key: "draft_description",
    label: "Draft a description",
    description: "Turns the structured facts already on the entry into a first-draft description.",
    capability: "content:manage",
    outputField: "description",
    inputFields: ["title", "material", "colour", "dimensions", "origin", "care"],
    context: ["title", "contentType", "terms", "locale"],
    costClass: "medium",
    maxSuggestions: 3,
    maxInputChars: 4_000,
    instructions:
      "Write a product description from the facts given, in the target locale. Use ONLY those " +
      "facts: do not invent a material, a measurement, a provenance or a claim about quality, " +
      "and do not describe anything that is not listed. If the facts are too thin for a " +
      "paragraph, write a shorter one rather than filling it. Plain prose, no headings, no " +
      "bullet points, no marketing superlatives.",
  }),

  defineAssistAction({
    key: "summarise_excerpt",
    label: "Summarise into an excerpt",
    description: "Shortens the body into a listing excerpt without adding anything to it.",
    capability: "content:manage",
    outputField: "excerpt",
    inputFields: ["title", "body", "description"],
    context: ["title", "locale"],
    costClass: "small",
    maxSuggestions: 3,
    maxInputChars: 8_000,
    instructions:
      "Summarise the text given into at most two sentences for a listing, in the target locale. " +
      "Every statement must already be in the text — a summary that adds is not a summary. Keep " +
      "the register of the original. Return plain text with no markup.",
  }),

  defineAssistAction({
    key: "propose_alt_text",
    label: "Propose alt text",
    description:
      "Suggests alt text for an image from the entry around it. Describes context, not pixels.",
    capability: "media:manage",
    outputField: "alt",
    inputFields: ["title", "caption", "description"],
    context: ["title", "contentType", "locale"],
    costClass: "small",
    maxSuggestions: 3,
    maxInputChars: 2_000,
    instructions:
      "Suggest alt text for an image, in the target locale, from the surrounding entry. Say what " +
      'the image is OF in one clause; do not begin with "image of" or "picture of", do not ' +
      "describe composition or colour you were not told about, and never guess at what the " +
      "picture shows. Under 125 characters. If the context does not say what the image shows, " +
      "return nothing rather than a guess.",
  }),

  defineAssistAction({
    key: "describe_image",
    label: "Describe an image for alt text",
    description:
      "Suggests alt text by showing the IMAGE to a vision model. The image itself leaves the " +
      "instance; private assets are refused.",
    capability: "media:manage",
    // The discriminant (T61.8): this action sends the asset's bytes, never
    // entry text — `inputFields` empty is enforced at construction, and the
    // run demands an assetId. Its own cost class and its own feature flag.
    media: "image",
    outputField: "alt",
    inputFields: [],
    context: ["locale"],
    costClass: "large",
    maxSuggestions: 1,
    // No entry text is sent (inputFields is empty, enforced above); the bound
    // that matters here is DESCRIBE_IMAGE_MAX_BYTES on the image itself.
    maxInputChars: 1,
    instructions:
      "Describe what the image shows, in the target locale, as alt text for accessibility: one " +
      "clause, under 125 characters, naming the subject and what matters about it. Do not begin " +
      'with "image of" or "picture of", and do not speculate beyond what is visible. If the ' +
      "image is purely decorative and carries no information, return an empty string rather " +
      "than inventing a description.",
  }),

  defineAssistAction({
    key: "propose_seo",
    label: "Propose an SEO title and description",
    description: "Writes the two search strings from the entry's own content.",
    capability: "content:manage",
    outputField: "seo",
    outputTarget: "seo",
    inputFields: ["title", "description", "excerpt", "body"],
    context: ["title", "contentType", "locale"],
    costClass: "small",
    maxSuggestions: 3,
    maxInputChars: 6_000,
    instructions:
      "Write a search title of at most 60 characters and a meta description of at most 155, in " +
      "the target locale, using only what the entry says. Return them as two lines: the title, " +
      "then the description. No keyword stuffing, no brand claims that are not in the input, and " +
      "no ellipsis to reach the length.",
  }),

  defineAssistAction({
    key: "suggest_terms",
    label: "Suggest taxonomy terms",
    description: "Proposes which of the EXISTING terms apply. It never invents one.",
    capability: "content:manage",
    outputField: "terms",
    outputTarget: "terms",
    inputFields: ["title", "description", "body"],
    context: ["title", "contentType", "terms", "candidateTerms", "locale"],
    costClass: "small",
    maxSuggestions: 1,
    maxInputChars: 6_000,
    instructions:
      "From the candidate terms listed (`candidateTerms`), name the ones that apply to this " +
      "entry, as a comma-separated list; `terms` are the ones it has already, and what you " +
      "name is ADDED to them. Choose ONLY from the candidates — a term that is not in the list " +
      "does not exist, and inventing one would create a taxonomy nobody agreed to. If none " +
      "clearly applies, return an empty list.",
  }),
];
