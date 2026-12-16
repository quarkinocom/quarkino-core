/** JSON schemas for the first-run tour (M62b T62.7, #8). */

export const tourStepResponseSchema = {
  type: "object",
  required: ["key", "title", "body", "target", "locale", "completed", "completedAt"],
  properties: {
    key: { type: "string" },
    title: { type: "string" },
    body: { type: ["string", "null"] },
    target: { type: ["string", "null"] },
    // The locale the step was SERVED in, which is not always the one asked
    // for: a step with no translation falls back to the default locale and
    // says so, rather than looking translated.
    locale: { type: "string" },
    completed: { type: "boolean" },
    completedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export const onboardingTourResponseSchema = {
  type: "object",
  required: ["locale", "steps", "completedCount", "totalCount"],
  properties: {
    locale: { type: "string" },
    steps: { type: "array", items: tourStepResponseSchema },
    completedCount: { type: "integer", minimum: 0 },
    totalCount: { type: "integer", minimum: 0 },
  },
} as const;

// Not a paginated list contract, deliberately: a tour is one ordered whole a
// client renders in sequence, and a page of coach-marks is not a thing. The
// bound is authorial — an instance that wrote two hundred steps has a content
// problem, not a pagination one.

export const completeStepBodySchema = {
  type: "object",
  required: ["stepKey"],
  additionalProperties: false,
  properties: {
    stepKey: { type: "string", minLength: 1, maxLength: 128 },
  },
} as const;
