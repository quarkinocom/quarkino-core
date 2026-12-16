import type { FastifyInstance } from "fastify";
import {
  deletePhoneChange,
  postPhoneChangeConfirm,
} from "../../controllers/account/phone-change.controller.js";
import {
  confirmPhoneChangeBodySchema,
  pendingPhoneChangeResponseSchema,
  phoneChangeResultResponseSchema,
} from "../../models/account/phone-change.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The second half of the two-phase phone change (#1086), under `/me/profile`
 * beside the email change's pair and for the same reason: the profile is where
 * the identity lives, and the pending state is read back from
 * `GET /me/profile` rather than from a third endpoint here.
 *
 * ## The REQUEST half is not here
 *
 * It is `PATCH /me/profile`, which is where a client has always sent a phone
 * number. Giving the request its own endpoint would have meant removing
 * `phone` from that body — a breaking change, and a silent one: an existing
 * client would have gone on sending it and gone on getting 200, with nothing
 * happening. Keeping the property and changing what it MEANS is additive.
 *
 * ## Why neither of these is behind a step-up
 *
 * The email change's pair is, because that flow moves the recovery channel: a
 * stolen session that completes it owns every future password reset. This one
 * does not. The phone is a sign-in identifier, so moving it still needs the
 * password to be worth anything, and the confirm endpoint already demands a
 * secret the caller can only have by holding the new number — which is a
 * stronger proof than a step-up, not a weaker one.
 *
 * Cancelling deliberately asks for even less. It is the SAFE direction: it
 * undoes a change rather than making one, and it is what somebody who reads the
 * notice on their email and did not ask for any of this needs to be able to do
 * immediately. A guard in front of the brake is a guard on the wrong pedal.
 *
 * ## Rate-limited, because a code is guessable
 *
 * Six digits is a million possibilities, which is a number a script walks. The
 * expiry does most of the work — fifteen minutes is the window an attacker has
 * — and this bounds how many guesses fit inside it. The REQUEST side is metered
 * separately, by the per-account ceiling in `profile.service.ts`, because what
 * it spends is money rather than attempts.
 */
export default function phoneChangeRoutes(fastify: FastifyInstance) {
  fastify.post<{ Body: { code: string } }>(
    "/profile/phone/confirm",
    {
      onRequest: fastify.authenticate,
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
      schema: {
        tags: ["profile"],
        summary: "Confirm a pending phone change with the code sent to the new number",
        operationId: "confirmMyPhoneChange",
        description:
          "Commits the pending number to the account and stamps it verified. Answers 200 with an " +
          "`outcome` of `changed`, `expired`, or `unavailable` — the last when somebody else " +
          "claimed the number while the change was open. A code that names no pending change, or " +
          "another account's, is 422 and says nothing about which.",
        security: [{ cookieAuth: [] }],
        body: confirmPhoneChangeBodySchema,
        response: {
          200: phoneChangeResultResponseSchema,
          400: errorRef,
          401: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postPhoneChangeConfirm,
  );

  fastify.delete(
    "/profile/phone",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Cancel a pending phone change",
        operationId: "cancelMyPhoneChange",
        description:
          "Drops the pending number. Idempotent: cancelling when nothing is pending is a 200, " +
          "not a 404 — the caller's intent is satisfied either way, and a 404 would report " +
          "whether a change was in flight.",
        security: [{ cookieAuth: [] }],
        response: { 200: pendingPhoneChangeResponseSchema, 401: errorRef },
      },
    },
    deletePhoneChange,
  );
}
