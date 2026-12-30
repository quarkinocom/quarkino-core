/**
 * The external-model port (M45 T45.2a) — the twin of the payment-gateway and
 * shipping-carrier ports, and the deliberate opposite of the Quark precedent.
 *
 * That precedent's whole AI module is one table,
 * `ai_assistant_threads(uuid, session_id, thread_id, …)`, where `thread_id` is
 * commented "OpenAI thread ID". One vendor's concept in a column name means the
 * vendor is not behind a seam — it is in the schema, and changing it is a
 * migration. Nothing here names a vendor, and nothing in `schema.prisma` does
 * either.
 *
 * ## Two implementations, not one interface with one
 *
 * D45.4: the owner needs different providers for domestic and foreign services
 * and both must exist at once. An interface nobody has ever had to satisfy
 * twice is an interface shaped around its single implementation, so the second
 * one ships with the first.
 */

import type { ChannelConfigField } from "../../notifications/providers/types.js";

/** What the caller must supply so a provider can talk to its vendor. */
export interface ProviderContext {
  /** Decrypted per-field credentials. Never logged, never returned by an endpoint. */
  credentials: Readonly<Record<string, string>>;
  /** Non-secret adapter configuration: the endpoint, the model, the price. */
  settings: Readonly<Record<string, unknown>>;
}

/**
 * One non-secret setting an adapter reads, declared the way a notification or a
 * carrier provider declares a config field (#135, #145): the panel draws the
 * form from it, and a save is checked against it. A secret is a credential and
 * is never declared here.
 */
export type AutomationSettingField = Pick<
  ChannelConfigField,
  | "name"
  | "labelKey"
  | "type"
  | "required"
  | "pattern"
  | "patternMessageKey"
  | "min"
  | "max"
  | "default"
> & {
  /** Message-catalogue key of the line of help under the field. */
  hintKey?: string;
};

/** What every adapter declares, whichever purpose it serves. */
export interface AutomationAdapter {
  key: string;
  /** The adapter's name, for one with no `labelKey`. */
  label: string;
  /** Message-catalogue key of the name an operator picks it by. */
  labelKey?: string;
  /**
   * The credential fields this adapter needs.
   *
   * Declared so the admin surface can ask for exactly these and the
   * configuration guard can refuse a row that is missing one: a provider
   * enabled without its key fails at configuration time rather than on the
   * first job.
   */
  credentialFields: readonly string[];
  /**
   * The settings it reads. Once declared, a save is checked against them and a
   * row is not enabled without the required ones. Leaving it out says nothing,
   * and the admin API answers `null`.
   */
  settingFields?: readonly AutomationSettingField[];
  /**
   * Whether a call reaches a vendor that charges for it. True unless declared
   * otherwise: an adapter that forgot to say must not have its spend hidden.
   */
  metered?: boolean;
}

/**
 * The unit a vendor bills in. Recorded per call so two vendors stay comparable.
 * `images` (M61 T61.8, AC 4) is for a vendor that prices a picture; one that
 * prices a picture's tokens reports `tokens`.
 */
export type UsageUnit = "characters" | "tokens" | "images";

export interface ProviderUsage {
  units: number;
  unitKind: UsageUnit;
}

/**
 * How a string must be handled, decided by the FIELD's declared translatability
 * (T45.2b) rather than by the provider.
 *
 * `richtext` is the one that costs work: translating the serialised form and
 * hoping is the shortcut, and translating the text nodes and reassembling is
 * the job. The provider is told which it is being given so it can preserve
 * structure rather than infer it from the string.
 */
export type TranslatableFormat = "text" | "richtext";

export interface TranslateItem {
  /** The caller's own handle for this string — a field key, or a node path. */
  key: string;
  text: string;
  format: TranslatableFormat;
}

/**
 * One glossary hint (M61 T61.2): a source term that must survive translation.
 * With `target`, the term must come back as exactly that string; without one,
 * it must come back unchanged.
 */
export interface GlossaryHint {
  term: string;
  target?: string;
}

export interface TranslateBatchInput {
  sourceLocale: string;
  targetLocale: string;
  items: readonly TranslateItem[];
  /**
   * Server-composed guidance — the brand voice (T45.3e), bounded in length.
   *
   * Never caller-supplied prompt text. There is no endpoint through which a
   * caller can put words in front of a model, and this field is not a way
   * around that: it is composed from configuration by the service.
   */
  guidance?: string;
  /**
   * The glossary hints for this batch (M61 T61.2) — handed only to an adapter
   * that declares {@link TranslationProvider.supportsGlossary}. For every
   * other adapter the caller protects terms with placeholders BEFORE the call
   * and the adapter never sees this field. Either way the caller verifies the
   * RETURNED text: a vendor that ignores its own glossary feature is exactly
   * the case AC 1 exists for.
   */
  glossary?: readonly GlossaryHint[];
}

/** One string's outcome. `text: null` with an `errorClass` is a per-item failure. */
export interface TranslateItemResult {
  key: string;
  text: string | null;
  errorClass?: string;
}

export interface TranslateBatchResult {
  items: TranslateItemResult[];
  usage: ProviderUsage;
}

/**
 * A translation provider.
 *
 * `translate` takes a BATCH because the cost and the latency of one call per
 * field are both real, and because a vendor that sees a whole record translates
 * it more consistently than one shown a field at a time.
 */
export interface TranslationProvider extends AutomationAdapter {
  /**
   * Declares that this vendor has its OWN glossary feature and should receive
   * {@link TranslateBatchInput.glossary} instead of placeholder-protected
   * text. No adapter declares it today — `http_json`'s documented contract has
   * no glossary field, and declaring it there would trust every configured
   * endpoint with a capability it never promised — but the seam exists so a
   * vendor-specific adapter can, and the verification path for it is tested.
   */
  supportsGlossary?: boolean;
  translate(input: TranslateBatchInput, context: ProviderContext): Promise<TranslateBatchResult>;
}

/**
 * A failure, classified.
 *
 * The vendor's own message never reaches a log or a caller: an error string can
 * carry a key back, and "invalid api key sk-…" is a credential in the logs.
 * `errorClass` is a closed vocabulary, and it is what the retry policy reads —
 * `transient` is retried, everything else is terminal.
 */
export const PROVIDER_ERROR_CLASSES = [
  "transient",
  "rate_limited",
  "unauthorised",
  "invalid_request",
  "unsupported_locale",
  "provider_error",
] as const;
export type ProviderErrorClass = (typeof PROVIDER_ERROR_CLASSES)[number];

/** Which classes are worth retrying. Everything else fails the item terminally. */
export const RETRYABLE_ERROR_CLASSES: ReadonlySet<ProviderErrorClass> = new Set([
  "transient",
  "rate_limited",
]);

/**
 * Which classes mean THIS PROVIDER IS UNAVAILABLE (M61 T61.3, D61.3).
 *
 * One set, two consumers, deliberately: these are the classes that FAIL OVER
 * to the next provider in the route, and the same classes are what count
 * toward opening a provider's breaker — both are statements about the
 * provider's availability, and two sets would eventually disagree about it.
 *
 * The full table, one row per class (also in the MR, per the task's DoD):
 *
 * | class                | fails over | why                                                    |
 * | -------------------- | ---------- | ------------------------------------------------------ |
 * | `transient`          | YES        | timeout / 5xx / connection — the provider is           |
 * |                      |            | unreachable; a second provider answers a question the  |
 * |                      |            | first never heard.                                     |
 * | `provider_error`     | YES        | the provider malfunctioned; same reasoning.            |
 * | `rate_limited`       | no         | a REFUSAL — the provider is up and said "not now".     |
 * |                      |            | Failing over pays a second vendor for an answer the    |
 * |                      |            | throttle was deferring; the in-place retry policy      |
 * |                      |            | (`RETRYABLE_ERROR_CLASSES`) already covers it. This is |
 * |                      |            | also where a vendor-side quota exhaustion lands.       |
 * | `unauthorised`       | no         | OUR credential is wrong — a configuration fact, not an |
 * |                      |            | availability event. Failing over would hide a dead     |
 * |                      |            | credential behind the secondary indefinitely, with no  |
 * |                      |            | breaker and no alert ever firing; the FAILED ledger    |
 * |                      |            | rows are what surface it.                              |
 * | `invalid_request`    | no         | the provider refused the CONTENT. The refusal is the   |
 * |                      |            | answer; a second opinion on it is paying twice (D61.3).|
 * | `unsupported_locale` | no         | a capability refusal, not an outage. Routing by        |
 * |                      |            | capability is IDEA territory, not a fallback's job.    |
 */
export const AUTOMATION_UNAVAILABLE_CLASSES: ReadonlySet<ProviderErrorClass> = new Set([
  "transient",
  "provider_error",
]);

/**
 * A provider failure, carrying its class and NOT the vendor's words.
 *
 * `cause` is kept for a debugger attached to the process and is never
 * serialised into a log line or a response by anything in this milestone.
 */
export class ProviderError extends Error {
  constructor(
    readonly errorClass: ProviderErrorClass,
    message: string,
    override readonly cause?: unknown,
    /**
     * What the vendor charged for an answer that could not be used (cut short,
     * refused, not what was asked for). The ledger records it on the FAILED
     * row: with no spend ceiling, spend nobody sees is the one thing the
     * accounting may not have.
     */
    readonly usage?: ProviderUsage,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

// --- generation (M45 T45.3a) ------------------------------------------------

/**
 * What an assist action sends, and it is ALL of it.
 *
 * `instructions` is composed server-side from the action's reviewed prompt and
 * the instance's brand voice (T45.3e). There is no endpoint through which a
 * caller supplies prompt text, and this field is not a way around that.
 *
 * `input` is the action's DECLARED fields, already built by an allow-list
 * (T45.3b). A provider receives a map and cannot ask for more.
 */
export interface GenerateInput {
  actionKey: string;
  instructions: string;
  input: Readonly<Record<string, string>>;
  locale: string;
  maxSuggestions: number;
}

export interface GenerateResult {
  /** Zero or more suggestions. Zero is an answer, not a failure. */
  suggestions: string[];
  usage: ProviderUsage;
}

/**
 * A generation provider — the assist half of the seam.
 *
 * Separate from {@link TranslationProvider} rather than one interface with two
 * methods, because #103 says plainly that the two vendors may differ: an
 * instance can translate through one and generate through another, and an
 * interface that demanded both would force a vendor to implement a capability
 * it does not have.
 */
export interface GenerationProvider extends AutomationAdapter {
  generate(input: GenerateInput, context: ProviderContext): Promise<GenerateResult>;
}

/**
 * What a vision call carries (M61 T61.8): the image ITSELF, which is the whole
 * reason this purpose exists apart from generation — and the whole reason the
 * caller, not this adapter, is responsible for the private-asset refusal. By
 * the time an adapter sees these bytes, the decision that they may leave the
 * instance has already been made and recorded.
 */
export interface DescribeImageInput {
  imageBase64: string;
  mimeType: string;
  /** The locale the alt text must be written in (AC 1). */
  locale: string;
  instructions: string;
}

export interface DescribeImageResult {
  /**
   * The suggested alt text. An EMPTY string is a first-class answer, not a
   * failure (AC 8): a decorative image's correct description is none.
   */
  altText: string;
  usage: ProviderUsage;
}

/**
 * A vision provider — image in, description out.
 *
 * Its own interface and its own registry for the reason generation has one: a
 * vendor that can translate or generate is not thereby one that can see, and a
 * configuration naming the wrong kind must fail at the configuration, not at
 * the first invocation.
 */
export interface VisionProvider extends AutomationAdapter {
  describeImage(input: DescribeImageInput, context: ProviderContext): Promise<DescribeImageResult>;
}
