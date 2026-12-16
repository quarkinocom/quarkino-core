/**
 * Response shapes for the provider callback endpoints (#532).
 *
 * These deliberately do NOT use the shared `ErrorResponse` envelope. The reader
 * of a webhook response is the PROVIDER, not this API's clients: Stripe reads
 * the acknowledgement to decide whether to retry, and a provider that receives
 * an unexpected shape re-delivers the event. The envelope is a contract with
 * our own frontend; this is a contract with someone else's system.
 *
 * They are declared rather than left blank so the OpenAPI document is truthful
 * about what a caller receives — an undeclared response documents nothing, and
 * lets Fastify serialise whatever the handler happens to return.
 */

export const webhookAckSchema = {
  type: "object",
  additionalProperties: false,
  properties: { received: { type: "boolean" } },
  description: "Stripe's expected acknowledgement — `received:false` asks Stripe to retry.",
} as const;

export const webhookAcceptedSchema = {
  type: "object",
  additionalProperties: false,
  properties: { accepted: { type: "boolean" } },
  description: "The event was accepted for processing.",
} as const;

/**
 * The provider-facing failure shape. A flat `{error: "<reason>"}` rather than
 * the envelope, because provider integrations log the raw body and a nested
 * envelope buries the reason an engineer needs when a delivery fails.
 */
export const webhookErrorSchema = {
  type: "object",
  additionalProperties: false,
  properties: { error: { type: "string" } },
} as const;
