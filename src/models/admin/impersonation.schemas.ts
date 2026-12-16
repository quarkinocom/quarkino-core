import { actorSchema } from "../common.schemas.js";

/**
 * Starting a support session (M34 T34.1b).
 *
 * The response names the subject in the shared closed actor shape (#545) and
 * says when the visit ends. Deliberately NOT the token: it travels as an
 * HttpOnly cookie, like every other session in this system, and a body that
 * also carried it would put a live credential into somewhere a client might log.
 */
export const startImpersonationResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "expiresAt"],
  properties: {
    subject: actorSchema,
    /**
     * When the session dies on its own. A support session is a bounded visit,
     * and a client that could not show the remaining time would have no way to
     * warn an operator before it lapses mid-task.
     */
    expiresAt: { type: "string", format: "date-time" },
  },
} as const;

export const userIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;
