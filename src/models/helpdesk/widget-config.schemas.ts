import { namedSchema } from "../named-schema.js";

/**
 * A widget's `config`: its appearance, its texts and its pre-chat form
 * (#183 D2, livechat-technical §2.3). Closed at every level
 * (`additionalProperties: false`) and bounded: every string has a length,
 * every map and list a size, so what a widget page is handed is never more
 * than this.
 *
 * The texts are the organisation's own content, written per locale by its
 * operator, and shown as written: data, not hard-coded copy (rule 6).
 *
 * Left out of the design's sketch, on purpose:
 *
 * - `appearance.avatarAssetId` and `launcherIcon: "assetId:<id>"`. Both name a
 *   stored file, which would need the asset's organisation checked and an
 *   "in use" refusal in the asset delete (the debt D1 recorded for the agent
 *   profile's avatar). They arrive with the lane that reads them.
 * - `proactive`, which the design marks "later".
 */

/** A locale code, as the departments' name maps take it. */
const LOCALE_KEY = {
  type: "string",
  pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$",
  maxLength: 16,
} as const;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength }) as const;

/** A label in each language: locale code → text. */
const labelMap = {
  type: "object",
  minProperties: 1,
  maxProperties: 30,
  propertyNames: LOCALE_KEY,
  additionalProperties: text(120),
} as const;

const textsOfOneLocale = namedSchema("HelpdeskWidgetTexts", {
  type: "object",
  additionalProperties: false,
  properties: {
    title: text(80),
    greeting: text(500),
    offlineGreeting: text(500),
    queueText: text(300),
    inputPlaceholder: text(120),
    privacyNotice: text(1000),
  },
} as const);

/** What kind of answer a pre-chat field takes. */
export const PRE_CHAT_FIELD_TYPES = ["text", "email", "phone", "select", "department"] as const;
/** The most fields one pre-chat form asks. */
export const PRE_CHAT_FIELDS_MAX = 10;

const preChatField = namedSchema("HelpdeskPreChatField", {
  type: "object",
  additionalProperties: false,
  required: ["key", "type"],
  properties: {
    key: {
      type: "string",
      maxLength: 32,
      pattern: "^[a-z][a-z0-9_]{0,31}$",
      description: "What the answer is stored under. Unique within the form.",
    },
    type: { type: "string", enum: PRE_CHAT_FIELD_TYPES },
    required: {
      description: "`offline_only`: asked for only when nobody is online (an email to reply to).",
      // One of three values, two of them booleans: an `anyOf` rather than a
      // union `type`, which the strict validator refuses.
      anyOf: [{ type: "boolean" }, { type: "string", enum: ["offline_only"] }],
    },
    label: labelMap,
    options: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      description: "A `select` field's choices; no other type takes any.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["value", "label"],
        properties: {
          value: { type: "string", maxLength: 40, pattern: "^[A-Za-z0-9_-]{1,40}$" },
          label: labelMap,
        },
      },
    },
  },
} as const);

export const widgetConfigSchema = namedSchema("HelpdeskWidgetConfig", {
  type: "object",
  additionalProperties: false,
  description:
    "Appearance, texts per locale, the pre-chat form and what the widget offers. Every part is " +
    "optional; the widget fills what is missing with its defaults, and a locale with no texts " +
    "falls back to the default locale's.",
  properties: {
    appearance: namedSchema("HelpdeskWidgetAppearance", {
      type: "object",
      additionalProperties: false,
      properties: {
        primaryColor: { type: "string", maxLength: 7, pattern: "^#[0-9A-Fa-f]{6}$" },
        textColor: { type: "string", maxLength: 7, pattern: "^#[0-9A-Fa-f]{6}$" },
        position: { type: "string", enum: ["bottom-right", "bottom-left"] },
        launcherIcon: { type: "string", enum: ["chat", "help"] },
        offsetX: { type: "integer", minimum: 0, maximum: 200 },
        offsetY: { type: "integer", minimum: 0, maximum: 200 },
      },
    }),
    texts: {
      type: "object",
      maxProperties: 30,
      propertyNames: LOCALE_KEY,
      additionalProperties: textsOfOneLocale,
    },
    preChat: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        fields: { type: "array", maxItems: PRE_CHAT_FIELDS_MAX, items: preChatField },
      },
    },
    features: {
      type: "object",
      additionalProperties: false,
      properties: {
        attachments: { type: "boolean" },
        rating: { type: "boolean" },
        transcript: { type: "boolean" },
        typingIndicator: { type: "boolean" },
        readReceipts: { type: "boolean" },
        showAgentNames: { type: "boolean" },
        showQueuePosition: { type: "boolean" },
      },
    },
  },
} as const);

export interface PreChatFieldConfig {
  key: string;
  type: (typeof PRE_CHAT_FIELD_TYPES)[number];
  required?: boolean | "offline_only";
  label?: Record<string, string>;
  options?: { value: string; label: Record<string, string> }[];
}

/** A config the schema admitted. */
export interface WidgetConfig {
  appearance?: Record<string, string | number>;
  texts?: Record<string, Record<string, string>>;
  preChat?: { enabled?: boolean; fields?: PreChatFieldConfig[] };
  features?: Record<string, boolean>;
}
