import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { verifySerial } from "../../services/inventory/verification.js";
import { joinWaitlist, unsubscribeFromWaitlist } from "../../services/inventory/waitlist.js";
import { registerWarranty } from "../../services/inventory/warranty.service.js";
import { storefrontOrganization } from "../../services/organization/storefront-key.service.js";
import {
  joinWaitlistBodySchema,
  joinWaitlistResponseSchema,
  leaveWaitlistPreviewResponseSchema,
  serialParamsSchema,
  serialVerificationResponseSchema,
  unsubscribeParamsSchema,
  warrantyRegistrationBodySchema,
  warrantyRegistrationResponseSchema,
} from "../../models/inventory/inventory.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Public serial verification (M38 T38.2b).
 *
 * "Is this piece one of yours?" — the question a buyer on a resale site asks.
 *
 * ## It is an enumeration oracle unless it is built not to be
 *
 * Anybody may ask about any string, so an attacker can walk the numbering space
 * and learn which serials exist: which models a shop sells, roughly how many,
 * and whether a specific piece has records. The defence is that a serial that
 * does not exist and one the instance declines to describe give the IDENTICAL
 * 404 — see `services/inventory/verification.ts`, where every negative path
 * throws the same error from the same branch.
 *
 * Closed by default, and each disclosable field is opted into separately.
 */
// Named, so the handler checks that read a route's handler can see them (F-454).
async function previewLeaveWaitlist(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ ok: true, action: "unsubscribe", confirmWith: "POST" });
}

async function leaveWaitlist(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  await unsubscribeFromWaitlist(request.params.token);
  return reply.code(200).send({ ok: true });
}

export default function serialVerificationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onSend", (_request, reply, payload, done) => {
    // A verification answer is about a physical object and changes rarely, but
    // it must not be cached by a shared proxy in a way that outlives an
    // operator switching disclosure off.
    reply.header("Cache-Control", "private, max-age=60");
    done(null, payload);
  });

  fastify.get<{ Params: { serial: string } }>(
    "/verify/:serial",
    {
      config: {
        // Tighter than the app default: this endpoint is the one somebody would
        // point a list of candidate serials at.
        rateLimit: { max: 20, timeWindow: "1 minute" },
      },
      schema: {
        tags: ["inventory"],
        summary: "Verify a serial",
        operationId: "verifySerial",
        description:
          "Returns only the fields this instance has chosen to disclose. A serial that does " +
          "not exist and one that is not disclosed give the same 404 — the endpoint never " +
          "confirms that a serial exists without describing it.",
        params: serialParamsSchema,
        response: {
          200: serialVerificationResponseSchema,
          400: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(await verifySerial(request.params.serial, storefrontOrganization(request))),
  );

  fastify.post<{
    Body: { productUnitId?: string; productEntryId?: string; email: string; consent: true };
  }>(
    "/waitlist",
    {
      // 🔴 Without this hook `request.user` is never populated, so the
      // `userId ?? null` below was `null` for everybody and every waitlist
      // entry was anonymous — while the column has a relation and the code
      // reads as though the linkage works (#1039). On THESE two routes only:
      // `verify` and `unsubscribe` do not read an identity, and giving them the
      // hook would widen what reaches two more public handlers for nothing.
      onRequest: fastify.authenticateOptional,
      config: {
        // Tighter than the app default. A join endpoint accepts an arbitrary
        // address, so it is both a spam vector and — without the care taken in
        // the service — a way to test whether an address is already on a list.
        rateLimit: { max: 10, timeWindow: "1 minute" },
      },
      schema: {
        tags: ["inventory"],
        summary: "Ask to be told when a product is back",
        operationId: "joinWaitlist",
        description:
          "Idempotent, and deliberately uninformative: joining an address that is already on " +
          "the list gives the same reply as joining a new one. Saying otherwise would tell " +
          "whoever asked that the address is on it.",
        body: joinWaitlistBodySchema,
        response: {
          202: joinWaitlistResponseSchema,
          400: errorRef,
          404: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    async (request, reply) => {
      await joinWaitlist({
        ...(request.body.productUnitId
          ? { productUnitId: request.body.productUnitId }
          : { productEntryId: request.body.productEntryId! }),
        email: request.body.email,
        // 🔴 `authUserId`, not `request.user.userId` (#1039). The raw JWT payload
        // is whatever `jwtVerify` decoded; `authUserId` is what
        // `authenticateOptional` decided, which is the same thing MINUS a 2FA
        // challenge token and MINUS a deactivated or deleted account. Reading
        // the payload would link a waitlist entry to a user the guard had
        // deliberately downgraded to a guest, and the hook would look like it
        // was working.
        userId: request.authUserId ?? null,
        // Resolved rather than read off the memo (#685): the locale plugin
        // fills `request.localeCode` in an `onSend` hook, which has not run
        // yet, so this stored undefined and every waiting visitor was told in
        // the instance default.
        locale: await resolveRequestLocale(request),
      });
      // 202, not 201: whether a row was created is exactly what this must not
      // disclose.
      return reply.code(202).send({ ok: true });
    },
  );

  // The link in the mail. It READS and writes nothing (F-454): a mail scanner or
  // a link preview follows every link, and a GET that unsubscribed would take
  // people off a list they never left. The page the link opens calls the POST
  // below when the person confirms.
  fastify.get<{ Params: { token: string } }>(
    "/waitlist/unsubscribe/:token",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["inventory"],
        summary: "What leaving the waitlist would do",
        operationId: "previewLeaveWaitlist",
        description:
          "Changes nothing. Answers what the same path does when POSTed, and answers the same for " +
          "a token that was never issued, so it is no way to test tokens.",
        params: unsubscribeParamsSchema,
        response: { 200: leaveWaitlistPreviewResponseSchema, 400: errorRef, 429: errorRef },
      },
    },
    previewLeaveWaitlist,
  );

  fastify.post<{ Params: { token: string } }>(
    "/waitlist/unsubscribe/:token",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["inventory"],
        summary: "Stop waiting for a product",
        operationId: "leaveWaitlist",
        description:
          "Idempotent and silent about whether the token was real — a 404 on an unknown token " +
          "would be a way to test tokens.",
        params: unsubscribeParamsSchema,
        response: { 200: joinWaitlistResponseSchema, 400: errorRef, 429: errorRef },
      },
    },
    leaveWaitlist,
  );

  fastify.post<{ Body: { serial: string; orderReference: string; email: string } }>(
    "/warranty/register",
    {
      // The same hook, for the same reason (#1039). Optional: a warranty may be
      // registered by somebody with no account, and an expired token is a guest
      // rather than a 401 — which is what `authenticateOptional` means and the
      // regression this change could otherwise introduce.
      onRequest: fastify.authenticateOptional,
      config: {
        // Tighter than the app default and tighter than serial verification,
        // because a successful registration is a CONFIRMED fact about a real
        // piece rather than a description of one. The per-address limit here is
        // the outer bound; the per-serial-PREFIX budget in the service is the
        // one that matters, because the attack is breadth across a numbering
        // space rather than depth on one serial.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
      schema: {
        tags: ["inventory"],
        summary: "Register a warranty",
        operationId: "registerWarranty",
        description:
          "Requires the serial AND the order it was sold on. A serial that does not exist, " +
          "one that is not on that order, and one somebody else has already registered all " +
          "give the SAME refusal — two distinguishable messages would be a lookup service " +
          "with extra steps. Cover runs from the order's payment date, so registering late " +
          "does not extend it.",
        body: warrantyRegistrationBodySchema,
        response: {
          201: warrantyRegistrationResponseSchema,
          400: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    async (request, reply) => {
      const registered = await registerWarranty({
        // The storefront's shop (#1106): a serial is unique only inside one.
        organizationId: storefrontOrganization(request),
        serial: request.body.serial,
        orderReference: request.body.orderReference,
        email: request.body.email,
        // `authUserId`, for the reason spelled out on the waitlist above: the
        // payload is what the token said, and this is what the guard decided.
        userId: request.authUserId ?? null,
      });
      return reply.code(201).send({
        serial: registered.serial,
        coverStartsAt: registered.startsAt.toISOString(),
        coverEndsAt: registered.endsAt.toISOString(),
        months: registered.months,
      });
    },
  );
}
