import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { caseTrackSchema, trackCaseBodySchema } from "../../models/case/case.schemas.js";
import { postTrackCase } from "../../controllers/case/case.controller.js";

/**
 * Public case tracking (M22 T22.3). Only case types that enable `guestTracking`
 * resolve here; every other lookup — wrong code, wrong email, or a login-only
 * type — is a 404 so a tracking code alone reveals nothing.
 */
export default function casesRoutes(fastify: FastifyInstance) {
  fastify.post<{ Body: { trackingCode: string; email: string } }>(
    "/track",
    {
      schema: {
        tags: ["cases"],
        summary: "Track a case publicly by tracking code + email (when the type allows it)",
        operationId: "trackCase",
        body: trackCaseBodySchema,
        response: { 200: caseTrackSchema, 400: errorRef, 404: errorRef, 409: errorRef },
      },
    },
    postTrackCase,
  );
}
