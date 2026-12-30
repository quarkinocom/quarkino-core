import type { FastifyInstance } from "fastify";
import {
  deletePhoneChange,
  postPhoneChangeConfirm,
  postPresentPhoneCode,
} from "../../controllers/account/phone-change.controller.js";
import {
  confirmPhoneChangeBodySchema,
  pendingPhoneChangeResponseSchema,
  phoneChangeResultResponseSchema,
  phoneCodeSentResponseSchema,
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
 * ## The request asks a step-up; the confirm and the cancel do not
 *
 * Moving or removing the number through `PATCH /me/profile` requires a fresh
 * step-up (F-070, decided in #22). The phone is a sign-in identifier, and where
 * sign-in by phone code is on, a stolen session that points it at a number the
 * attacker holds owns the account: the code sent to the new number proves who
 * holds THAT number, not that the owner asked. Once the request has passed the
 * wall, the confirm endpoint demands the code, which the step-up does not
 * replace.
 *
 * Cancelling asks for nothing more than the session. It is the SAFE direction: it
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
  fastify.post(
    "/profile/phone/code",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Send a code to the account's present, unverified number",
        operationId: "requestMyPhoneCode",
        description:
          "For a number support or an import wrote, which `PATCH /me/profile` cannot prove: sending " +
          "the same number changes nothing. `POST /me/profile/phone/confirm` takes the code. It " +
          "replaces a change that is open. Counted with the changes of number, six an hour. A " +
          "verified number is 409 `account.phone_already_verified`; no number, 422 " +
          "`account.phone_not_set`; one no gateway reaches, 422 " +
          "`account.phone_verification_unavailable`.",
        security: [{ cookieAuth: [] }],
        response: {
          200: phoneCodeSentResponseSchema,
          401: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postPresentPhoneCode,
  );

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
          "Commits the pending number to the account and stamps it verified, or stamps the present " +
          "one where the code was asked for it (`changed` too). Answers 200 with an " +
          "`outcome` of `changed`, `expired`, or `unavailable` — the last when somebody else " +
          "claimed the number while the change was open, or the present number was replaced. A code that names no pending change, or " +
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
