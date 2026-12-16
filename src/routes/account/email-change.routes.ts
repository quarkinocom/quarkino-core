import type { FastifyInstance } from "fastify";
import {
  deleteEmailChange,
  postEmailChange,
} from "../../controllers/account/email-change.controller.js";
import {
  pendingEmailChangeResponseSchema,
  requestEmailChangeBodySchema,
} from "../../models/account/email-change.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";

/**
 * The two-phase email change (M34 T34.6b), under `/me/profile` because the
 * profile is where the identity lives — the pending state is read back from
 * `GET /me/profile` rather than from a third endpoint here.
 *
 * ## Both of these are behind an UNCONDITIONAL step-up
 *
 * `buildFreshStepUpGuard` is the same wall impersonation sits behind, and for
 * the same reason: the risk is an unattended or stolen session, and a session
 * cookie alone is exactly what an attacker has. Moving the recovery channel is
 * the single most valuable thing they could do with it.
 *
 * That wall is only fair if every account can pass it, which is why completing
 * any sign-in now opens a step-up window (see `auth.controller.ts`). Before
 * that, a passwordless customer with no second factor could never step up at
 * all, and an unconditional guard here would have been a feature they could
 * not use.
 *
 * ## Rate-limited, because the recipient is chosen by the caller
 *
 * The confirmation goes to an address the caller names, so an unlimited
 * endpoint is an open relay for one message at a time. Five an hour is far more
 * than anybody changing their own address needs.
 */
export default function emailChangeRoutes(fastify: FastifyInstance) {
  const requireFreshStepUp = buildFreshStepUpGuard(fastify);

  fastify.post<{ Body: { email: string } }>(
    "/profile/email",
    {
      onRequest: fastify.authenticate,
      preHandler: requireFreshStepUp,
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        tags: ["profile"],
        summary: "Request a change of the account's email address (two-phase)",
        operationId: "requestMyEmailChange",
        description:
          "Stores the new address as PENDING and emails it a confirmation link; the current " +
          "address stays authoritative until that link is followed, and is notified that a " +
          "change was requested. Requires a recent re-authentication (step-up).",
        security: [{ cookieAuth: [] }],
        body: requestEmailChangeBodySchema,
        response: {
          200: pendingEmailChangeResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postEmailChange,
  );

  fastify.delete(
    "/profile/email",
    {
      onRequest: fastify.authenticate,
      preHandler: requireFreshStepUp,
      schema: {
        tags: ["profile"],
        summary: "Cancel a pending email change",
        operationId: "cancelMyEmailChange",
        security: [{ cookieAuth: [] }],
        response: { 200: pendingEmailChangeResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    deleteEmailChange,
  );
}
