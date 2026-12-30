const jsonObject = { type: "object", additionalProperties: true } as const;

/**
 * Who may see a block, and from when (M63 T63.3, #475).
 *
 * Nullable everywhere, and every existing block has all three null — which is
 * what makes adoption invisible until somebody schedules something. Bounds are
 * an instant rather than a date: "from Friday" means nothing without a timezone
 * and this API has never guessed one.
 */
const visibilityProperties = {
  requiresEntitlement: { type: ["string", "null"], maxLength: 80 },
  visibleFrom: { type: ["string", "null"], format: "date-time", maxLength: 40 },
  visibleUntil: { type: ["string", "null"], format: "date-time", maxLength: 40 },
} as const;

export const addBlockBodySchema = {
  type: "object",
  required: ["blockTypeId", "data"],
  additionalProperties: false,
  properties: {
    blockTypeId: { type: "string", minLength: 1 },
    data: jsonObject,
    /**
     * The column to place the block in (M46 T46.1a). Optional, and its absence
     * is not a default so much as the whole of the old behaviour: a block
     * placed without one gets a full-width row of its own, which is exactly the
     * flat composition this endpoint produced before rows existed.
     */
    columnId: { type: "string", minLength: 1, maxLength: 64 },
    ...visibilityProperties,
  },
} as const;

export const updateBlockBodySchema = {
  type: "object",
  required: ["data"],
  additionalProperties: false,
  properties: {
    data: jsonObject,
    // Omitted leaves the schedule alone; `null` clears it. A PATCH that
    // silently unscheduled a block because it did not mention the field would
    // be the worst of the three possible behaviours.
    ...visibilityProperties,
  },
} as const;

export const reorderBlocksBodySchema = {
  type: "object",
  required: ["blockIds"],
  additionalProperties: false,
  properties: {
    blockIds: {
      type: "array",
      // Bounded, not de-duplicated and not required to be non-empty: an empty
      // list and a duplicate are both refusals of the PERMUTATION property, and
      // that property has one owner (#975). See `utils/ordering.ts`.
      maxItems: 500,
      items: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
} as const;

export const blockParamsSchema = {
  type: "object",
  required: ["id", "blockId"],
  properties: {
    id: { type: "string", minLength: 1 },
    blockId: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

export const blockDeleteQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    /** M46 T46.1b. */
    force: {
      type: "boolean",
      default: false,
      description: "Confirms removing a block that still contains rows: they go with it.",
    },
  },
} as const;
