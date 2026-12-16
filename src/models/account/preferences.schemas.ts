/**
 * `/me/preferences` (M34 T34.6a).
 *
 * The response describes the registry as well as the answers, so a client can
 * render the screen without a hard-coded list of switches — the same shape the
 * sale-rules panels use, and for the same reason: a front end that knows which
 * preferences exist is a front end that has to be redeployed to add one.
 */
const preferenceSchema = {
  type: "object",
  properties: {
    key: { type: "string", examples: ["notifications.order_updates"] },
    type: { type: "string", enum: ["boolean"] },
    // What it reads as for somebody who has never answered...
    default: { type: "boolean" },
    // ...and what this person actually gets.
    value: { type: "boolean" },
    // Resolved in the caller's language, with the key beside it so a client may
    // translate it itself (M27).
    label: { type: "string" },
    labelKey: { type: "string" },
    description: { type: "string" },
    descriptionKey: { type: "string" },
  },
} as const;

export const preferencesResponseSchema = {
  type: "object",
  properties: { preferences: { type: "array", items: preferenceSchema } },
} as const;

/**
 * A partial update, keyed by preference.
 *
 * `additionalProperties: true` is the deliberate choice (#530 AC9 asks that the
 * posture be stated rather than assumed). The registry decides which keys
 * exist; a schema that listed them would be a second copy of that list, edited
 * every time a preference is added, and a 400 naming no key is a worse answer
 * than the service's 422 naming the one that was wrong.
 */
export const updatePreferencesBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: true,
  examples: [{ "notifications.order_updates": false }],
} as const;
