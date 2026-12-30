import { namedSchema } from "../named-schema.js";

/**
 * JSON schemas for the order-workflow admin API (M29 T29.13).
 *
 * Effect keys are plain strings here on purpose: the closed set lives in the
 * code registry, and the service checks against it so the error can name the
 * offending key. An enum in the schema would go stale the moment a milestone
 * registers a new effect.
 */

const KEY = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" } as const;
const EFFECT_KEYS = {
  type: "array",
  items: { type: "string", minLength: 1, maxLength: 128 },
  maxItems: 20,
} as const;

const stateSchema = {
  type: "object",
  required: ["key", "name", "category"],
  properties: {
    key: KEY,
    name: { type: "string", minLength: 1, maxLength: 120 },
    nameKey: { type: ["string", "null"], maxLength: 120 },
    category: {
      type: "string",
      enum: ["PENDING", "PROCESSING", "COMPLETED", "CANCELLED", "REFUNDED"],
    },
    isInitial: { type: "boolean" },
    isTerminal: { type: "boolean" },
    isEntry: { type: "boolean" },
    sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
    paid: { type: "boolean" },
    fulfilled: { type: "boolean" },
    stockCommitted: { type: "boolean" },
    customerVisible: { type: "boolean" },
  },
} as const;

const transitionSchema = {
  type: "object",
  required: ["key", "label", "fromKey", "toKey"],
  properties: {
    key: KEY,
    label: { type: "string", minLength: 1, maxLength: 160 },
    fromKey: KEY,
    toKey: KEY,
    requiredCapability: { type: ["string", "null"], maxLength: 64 },
    guardKeys: EFFECT_KEYS,
    preEffectKeys: EFFECT_KEYS,
    effectKeys: EFFECT_KEYS,
    postEffectKeys: EFFECT_KEYS,
    allowCustomer: { type: "boolean" },
    allowAdmin: { type: "boolean" },
    // A minute is the floor; a year is well past any sane auto-cancel.
    autoAfterMinutes: { type: ["integer", "null"], minimum: 1, maximum: 525600 },
    sortOrder: { type: "integer", minimum: 0, maximum: 10000 },
  },
} as const;

/** A name the read adds. Taken and ignored, so that a row read can be written back as it is. */
const readOnlyName = {
  type: ["string", "null"],
  maxLength: 200,
  description: "Ignored: what the read says of the row, taken so that it can be sent back whole.",
} as const;

export const orderStateBodySchema = {
  ...stateSchema,
  properties: { ...stateSchema.properties, label: readOnlyName, labelKey: readOnlyName },
  additionalProperties: false,
} as const;
export const orderTransitionBodySchema = {
  ...transitionSchema,
  properties: {
    ...transitionSchema.properties,
    localizedLabel: readOnlyName,
    labelKey: readOnlyName,
  },
  additionalProperties: false,
} as const;

export const orderWorkflowKeyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const orderWorkflowResponseSchema = namedSchema("OrderWorkflow", {
  type: "object",
  required: ["version", "states", "transitions", "effects"],
  properties: {
    version: { type: "integer" },
    states: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          name: { type: "string" },
          nameKey: { type: ["string", "null"] },
          label: {
            type: "string",
            description:
              "What the state is called in the request's language: a translation somebody wrote, " +
              "else the built-in word while `name` is still the one it came with, else `name`. " +
              "`name` is what a form edits.",
          },
          labelKey: {
            type: ["string", "null"],
            description: "The message of `label`; null for a name or a translation somebody wrote.",
          },
          category: { type: "string" },
          isInitial: { type: "boolean" },
          isTerminal: { type: "boolean" },
          isEntry: { type: "boolean" },
          sortOrder: { type: "integer" },
          paid: { type: "boolean" },
          fulfilled: { type: "boolean" },
          stockCommitted: { type: "boolean" },
          customerVisible: { type: "boolean" },
        },
      },
    },
    transitions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          localizedLabel: {
            type: "string",
            description:
              "`label` in the request's language while it is the one the move came with; a label " +
              "an operator wrote, as it is.",
          },
          labelKey: {
            type: ["string", "null"],
            description: "The message of `localizedLabel`; null for a label an operator wrote.",
          },
          fromKey: { type: "string" },
          toKey: { type: "string" },
          requiredCapability: { type: ["string", "null"] },
          guardKeys: { type: "array", items: { type: "string" } },
          preEffectKeys: { type: "array", items: { type: "string" } },
          effectKeys: { type: "array", items: { type: "string" } },
          postEffectKeys: { type: "array", items: { type: "string" } },
          allowCustomer: { type: "boolean" },
          allowAdmin: { type: "boolean" },
          autoAfterMinutes: { type: ["integer", "null"] },
          sortOrder: { type: "integer" },
        },
      },
    },
    /** The closed registry an owner may point a transition at. */
    effects: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          kind: { type: "string" },
          description: { type: "string" },
        },
      },
    },
    /** Anything incoherent about the CURRENT graph, surfaced in the screen. */
    problems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          code: { type: "string" },
          detail: { type: "string" },
          messageKey: {
            type: "string",
            description: "The catalogue key of `message`, `order_workflow.<code>` (#221).",
          },
          message: {
            type: "string",
            description: "The problem in the reader's language, naming `detail` (#221).",
          },
        },
      },
    },
  },
} as const);
