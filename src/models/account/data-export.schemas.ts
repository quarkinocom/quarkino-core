/**
 * `/me/data-export` (#547 T547.3a).
 *
 * The response is a STATE, never the data. Nothing here carries the bundle, the
 * collection token or the object it is stored under — the whole point of the
 * asynchronous shape is that the file is fetched somewhere that asks for a
 * second proof of identity.
 */
const requestSchema = {
  type: ["object", "null"],
  properties: {
    id: { type: "string" },
    status: { type: "string", enum: ["PENDING", "READY", "FAILED", "EXPIRED"] },
    requestedAt: { type: "string", format: "date-time" },
    completedAt: { type: ["string", "null"], format: "date-time" },
    // When the built file stops being collectable.
    expiresAt: { type: ["string", "null"], format: "date-time" },
    sizeBytes: { type: ["integer", "null"] },
    // A short, self-written reason. Never a database error.
    error: { type: ["string", "null"] },
  },
} as const;

export const dataExportResponseSchema = {
  type: "object",
  properties: { request: requestSchema },
} as const;
