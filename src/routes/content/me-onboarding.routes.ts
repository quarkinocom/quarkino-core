import type { FastifyInstance } from "fastify";
import {
  completeOnboardingStep,
  getOnboardingTour,
} from "../../services/content/onboarding/onboarding.service.js";
import {
  completeStepBodySchema,
  onboardingTourResponseSchema,
} from "../../models/onboarding/onboarding.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/**
 * The first-run tour and this account's progress through it (M62b T62.7, #8).
 *
 * 🔒 The actor comes from the session and nowhere else. There is no path
 * segment, query parameter or body field naming a user, so no request shape
 * reaches another account's progress (AC 5).
 *
 * On `/me` rather than `/admin` because the tour is not an administrative
 * surface: a customer meets it too, and gating it behind an admin prefix would
 * be a first-run experience only operators ever get.
 */
export default function meOnboardingRoutes(fastify: FastifyInstance) {
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/onboarding",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The first-run tour, localised, with this account's progress",
        operationId: "getMyOnboarding",
        description:
          "The tour is CONTENT — entries of the `tour` content type — so an instance authors and " +
          "translates its own onboarding. An instance with no tour authored gets an empty tour " +
          "and a 200, never a 404. Steps pointing at a feature this instance has disabled are " +
          "omitted. Each step reports the locale it was actually served in, so a step that fell " +
          "back to the default locale is visible as such rather than looking translated.",
        security: sec,
        response: { 200: onboardingTourResponseSchema, 401: errorRef },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(await getOnboardingTour(request.user.userId, await resolveRequestLocale(request))),
  );

  fastify.post<{ Body: { stepKey: string } }>(
    "/onboarding/complete",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Record an onboarding step as complete",
        operationId: "completeMyOnboarding",
        description:
          "Idempotent: completing an already-complete step succeeds and keeps the original " +
          "completion time. Progress is recorded against the step's authored key, never against " +
          "an entry id — so re-authoring or translating a step keeps progress, and a newly added " +
          "step is incomplete for everyone. Returns the whole tour so the caller's counts and " +
          "steps cannot disagree.",
        security: sec,
        body: completeStepBodySchema,
        response: {
          200: onboardingTourResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(
          await completeOnboardingStep(
            request.user.userId,
            request.body.stepKey,
            await resolveRequestLocale(request),
          ),
        ),
  );
}
