import type { Capability } from "../authz/capabilities.js";

/**
 * What an assist action IS (M45 T45.3a).
 *
 * The counter-design to Quark's `Modules/AiAssistant`, whose entire surface is
 * a free-form chat thread — an unbounded surface with unbounded cost and
 * unbounded output. #102 rules that out, so this is a CLOSED set of declared
 * actions, each with a fixed purpose, a reviewed prompt held in code, and an
 * explicit list of what it is allowed to see.
 *
 * There is no free-form prompt endpoint and there never will be. A "just for
 * testing" one added during development is how a closed set stops being closed,
 * so `assist-registry.test.ts` enumerates the routes and refuses one.
 */

/**
 * What an action may be told, beyond the entry's own fields.
 *
 * A CLOSED vocabulary, and the reason is D45.4's never-send list: every member
 * here is a fact about the CONTENT, and none of them is a person's. The
 * boot guard checks each against `personal-data.ts`, so a member added later
 * that reaches a personal model fails at load rather than at a leak.
 */
export const ASSIST_CONTEXT_ITEMS = [
  /** The entry's own title. */
  "title",
  /** The content type's key — "what kind of thing is this". */
  "contentType",
  /** The names of the taxonomy terms on the entry. */
  "terms",
  /**
   * The vocabulary the action may choose from: the names of the terms whose
   * taxonomy applies to the entry's content type (F-190). Names only, like the
   * rest, and not what the entry already has.
   */
  "candidateTerms",
  /** The locale the suggestion should be written in. */
  "locale",
] as const;
export type AssistContextItem = (typeof ASSIST_CONTEXT_ITEMS)[number];

/**
 * How expensive one invocation is expected to be.
 *
 * Declared per action and recorded on the usage row, so "which action is the
 * bill" is answerable without inferring it from token counts. It is a label,
 * not a limit — with no spend ceiling in the design (D45.4), the controls are
 * the kill switch and the rate limits.
 */
export const ASSIST_COST_CLASSES = ["small", "medium", "large"] as const;
export type AssistCostClass = (typeof ASSIST_COST_CLASSES)[number];

export interface AssistActionDefinition {
  /** Stable key, lower snake_case: `draft_description`, `propose_alt_text`. */
  key: string;
  label: string;
  /** What it is for, in a sentence an operator would recognise. */
  description: string;
  /** The capability an operator needs. Never null — nothing here is public. */
  capability: Capability;
  /**
   * What this action SENDS (M61 T61.8). Absent means entry text built by the
   * allow-list below — every action before T61.8. `"image"` means the asset's
   * own bytes and nothing textual from the entry: `inputFields` must be empty,
   * and the run demands an `assetId`. A different capability class, and the
   * reason such an action sits behind its own feature flag.
   */
  media?: "image";
  /**
   * The entry field the suggestion is FOR.
   *
   * Required: an action with no declared output has nowhere for its answer to
   * go, and "the editor will paste it somewhere" is not a contract.
   */
  outputField: string;
  /**
   * WHERE an accepted answer is written (#1000).
   *
   * 🔴 `outputField` is the name of the thing; this is the place it goes, and
   * conflating them is the defect. `acceptSuggestion` wrote every action's
   * answer into `entry.data[outputField]`, so an SEO suggestion landed in
   * `data.seo` — a field nothing reads, while the `seo` COLUMN that renders the
   * page stayed empty — and a term suggestion became the string `data.terms`
   * rather than a term. Two of the six actions could not be accepted at all,
   * and both failed silently, with a 200 and a write nobody wanted.
   *
   * Absent means `data`, which is where four of the six belong.
   */
  outputTarget?: "seo" | "terms";
  /**
   * EXACTLY the entry field keys this action sends. An allow-list (T45.3b).
   *
   * Anything not named here is not sent, enforced at construction rather than
   * by review — the difference between failing closed and failing open.
   */
  inputFields: readonly string[];
  /** Which of the closed context items it also sends. */
  context: readonly AssistContextItem[];
  costClass: AssistCostClass;
  /** How many alternatives one invocation may return. */
  maxSuggestions: number;
  /** The payload cap. An oversized input is TRUNCATED per field, never sent unbounded. */
  maxInputChars: number;
  /**
   * The reviewed prompt, held in code.
   *
   * In code and not in a setting, because a prompt is the action's behaviour: a
   * prompt an operator can edit is an action whose behaviour nobody reviewed.
   * The instance's VOICE is configuration (T45.3e) and is composed around this,
   * never over it.
   */
  instructions: string;
}
