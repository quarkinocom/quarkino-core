import type { FastifyInstance } from "fastify";
import { nextCharge } from "../../services/membership/next-charge.js";
import {
  listOwnSubscriptions,
  readOwnSubscription,
  setAutoRenew,
} from "../../services/membership/subscription.service.js";
import {
  listOwnMandates,
  readOwnMandate,
  replaceMandate,
  revokeMandate,
  startMandateSetup,
} from "../../services/membership/mandate.service.js";
import {
  getMyRenewalInvoice,
  postMyMembershipCard,
} from "../../controllers/membership/me-memberships.controller.js";
import { resolveDefaultPaymentProviderKey } from "../../modules/payments/public/index.js";
import {
  attachCardBodySchema,
  renewalInvoiceParamsSchema,
  autoRenewBodySchema,
  confirmMandateSetupBodySchema,
  mandateEnvelopeSchema,
  mandateListResponseSchema,
  mandateResponseSchema,
  mandateSetupResponseSchema,
  nextChargeResponseSchema,
  mandateIdParamsSchema,
  startMandateSetupBodySchema,
  subscriptionIdParamsSchema,
  subscriptionListResponseSchema,
  subscriptionResponseEnvelopeSchema,
} from "../../models/membership/plan.schemas.js";
import { errorRef, fileResponse } from "../../models/common.schemas.js";
import { orderDocumentRenderPendingSchema } from "../../models/order/order.schemas.js";

/**
 * The memberships this account holds (M48 T48.1b AC4).
 *
 * On `/me` rather than `/admin`, on the `me-organizations` precedent: holding a
 * membership is a property of the ACCOUNT, and the holder is a customer who is
 * an administrator nowhere.
 *
 * 🔒 The owner is taken from the session and never from the request. There is
 * no query parameter, path segment or body field naming a customer, so there is
 * nothing here to point at somebody else's membership — and the single-read
 * ownership check in the service means another customer's id is a 404 rather
 * than a 403 that would confirm it exists.
 */
export default function meMembershipRoutes(fastify: FastifyInstance) {
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/memberships",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The memberships this account holds",
        operationId: "listMyMemberships",
        description:
          "Every membership, current and past, newest first. `inGrace` says whether a membership " +
          "is past its end date and still inside its grace period — being in grace is never " +
          "indistinguishable from being fully active.",
        security: sec,
        response: { 200: subscriptionListResponseSchema, 401: errorRef },
      },
    },
    async (request, reply) => reply.code(200).send(await listOwnSubscriptions(request.user.userId)),
  );

  fastify.get<{ Params: { id: string } }>(
    "/memberships/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "One membership this account holds",
        operationId: "getMyMembership",
        description: "Another account's membership is a 404, never a 403.",
        security: sec,
        params: subscriptionIdParamsSchema,
        response: {
          200: subscriptionResponseEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    async (request, reply) =>
      reply.code(200).send(await readOwnSubscription(request.user.userId, request.params.id)),
  );

  fastify.get<{ Params: { id: string } }>(
    "/memberships/:id/next-charge",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "What this membership will next be charged, and on which card",
        operationId: "getMyMembershipNextCharge",
        description:
          "Null throughout when nothing will be charged — the honest answer for a membership " +
          "that does not renew itself, rather than a fabricated next date. The card is described " +
          "exactly as the payment provider describes it; no card number, expiry or security code " +
          "exists anywhere in this system to describe.",
        security: sec,
        params: subscriptionIdParamsSchema,
        response: { 200: nextChargeResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    async (request, reply) =>
      reply.code(200).send(await nextCharge(request.user.userId, request.params.id)),
  );

  fastify.post<{ Params: { id: string }; Body: { autoRenew: boolean } }>(
    "/memberships/:id/auto-renew",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Turn automatic renewal on or off",
        operationId: "setMyMembershipAutoRenew",
        description:
          "Turning it OFF is not a cancellation: the membership runs to the end date already " +
          "paid for and simply does not renew. The stored card is kept, so turning it back on " +
          "before the end date needs no re-entry and costs no period.",
        security: sec,
        params: subscriptionIdParamsSchema,
        body: autoRenewBodySchema,
        response: {
          200: subscriptionResponseEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(await setAutoRenew(request.user.userId, request.params.id, request.body.autoRenew)),
  );

  fastify.get<{ Params: { id: string; cycleNumber: number } }>(
    "/memberships/:id/renewals/:cycleNumber/invoice",
    {
      onRequest: fastify.authenticate,
      // Each first download renders a page (queued CPU work); repeats are a
      // cached read. The same ceiling as an order's document.
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        tags: ["profile"],
        summary: "Download the invoice of one of my membership's renewals as a PDF",
        operationId: "downloadMyMembershipRenewalInvoicePdf",
        description:
          "The invoice issued when a renewal was paid, which has no order to hang off. Rendered " +
          "in the background in the requester's language: answers with the file when it is ready " +
          "in time, otherwise 202 with the state to retry on. Another account's membership, a " +
          "renewal that does not exist, one not yet paid and one paid by an order (whose invoice " +
          "is the order's) are all the same 404.",
        security: sec,
        params: renewalInvoiceParamsSchema,
        response: {
          200: fileResponse("application/pdf", "The invoice, as a PDF attachment."),
          202: orderDocumentRenderPendingSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    getMyRenewalInvoice,
  );

  fastify.post<{ Params: { id: string }; Body: { mandateId: string } }>(
    "/memberships/:id/card",
    {
      onRequest: fastify.authenticate,
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["profile"],
        summary: "Choose the stored card this membership renews on",
        operationId: "setMyMembershipCard",
        description:
          "Puts one of this account's own ACTIVE cards on one of its ACTIVE memberships. It is " +
          "only the choice of card: whether the membership renews stays the separate consent " +
          "given at `/auto-renew`, and a membership already renewing on another card is moved " +
          "with its renewal left as it was, so the replaced card can be removed afterwards " +
          "without stopping it. Another account's card or membership is a 404, and an ended " +
          "membership or a card that can no longer be charged is a 409.",
        security: sec,
        params: subscriptionIdParamsSchema,
        body: attachCardBodySchema,
        response: {
          200: subscriptionResponseEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postMyMembershipCard,
  );

  // --- the stored cards (T48.4c) -------------------------------------------

  fastify.get(
    "/payment-cards",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The cards this account has authorised for automatic renewal",
        operationId: "listMyPaymentCards",
        description:
          "The provider's own display hint and the dates. The provider TOKEN — the whole " +
          "authorisation to charge — is never in a response.",
        security: sec,
        response: { 200: mandateListResponseSchema, 401: errorRef },
      },
    },
    async (request, reply) => reply.code(200).send(await listOwnMandates(request.user.userId)),
  );

  /**
   * Opening a customer-present flow to store a card (#891, T48.4c).
   *
   * The missing half of the surface: `authoriseMandate` rides on a purchase, so
   * before this a customer whose card expired had no way to give us another one
   * — and nothing in the product ever reached it at all, which is why every
   * endpoint here could only ever answer empty.
   *
   * 🔒 What this hands out is a gateway setup authority, not a credential. It
   * carries no money, it is bound to a setup the gateway created for this
   * account, and it is useless to anyone who cannot complete the gateway's own
   * card form. Nothing about a card reaches this API at any point: the customer
   * types the number on the gateway's side and the confirm below reads the
   * TOKEN back from the gateway rather than accepting one from the browser.
   */
  fastify.post(
    "/payment-cards/setup",
    {
      onRequest: fastify.authenticate,
      // The same shape as checkout's: this opens a gateway object, so it is
      // cheap for us and not free for the gateway, and a person does it once.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["profile"],
        summary: "Begin storing a card for automatic renewal",
        operationId: "beginMyPaymentCardSetup",
        description:
          "Opens a customer-present setup at the payment gateway and returns what the browser " +
          "needs to finish it. No money moves — a nominal charge and refund would be a real fee " +
          "and a line on a statement. The card is entered on the gateway's side and never " +
          "reaches this API. 400 when the configured gateway cannot hold a stored card.",
        security: sec,
        body: startMandateSetupBodySchema,
        response: { 200: mandateSetupResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    async (request, reply) => {
      const providerKey = await resolveDefaultPaymentProviderKey();
      const setup = await startMandateSetup(request.user.userId, providerKey);
      return reply.header("cache-control", "private, no-store").code(200).send({ setup });
    },
  );

  fastify.post<{ Body: { providerRef: string; replaces?: string | null } }>(
    "/payment-cards",
    {
      onRequest: fastify.authenticate,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["profile"],
        summary: "Finish storing a card, optionally replacing another",
        operationId: "storeMyPaymentCard",
        description:
          "Reads the stored instrument back FROM the gateway — a client-supplied token would be " +
          "a client choosing what we may charge. `replaces` revokes that card at the gateway " +
          "once the new one is stored, in that order: the reverse would leave a customer whose " +
          "new card was declined with no card at all and no way to put the old one back. A " +
          "setup the gateway says stored nothing → 400.",
        security: sec,
        body: confirmMandateSetupBodySchema,
        response: { 200: mandateResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    async (request, reply) => {
      const providerKey = await resolveDefaultPaymentProviderKey();
      const result = await replaceMandate(request.user.userId, {
        providerKey,
        providerRef: request.body.providerRef,
        replaces: request.body.replaces ?? null,
      });
      return reply.header("cache-control", "private, no-store").code(200).send(result);
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/payment-cards/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Stop us charging this card",
        operationId: "deleteMyPaymentCard",
        description:
          "Revoked AT THE PROVIDER, not merely forgotten here — a token we deleted our copy of " +
          "would still be a live authorisation. Any membership renewing on it stops renewing and " +
          "runs to its paid end date; revoking a card is not a cancellation.",
        security: sec,
        params: mandateIdParamsSchema,
        response: { 200: mandateEnvelopeSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    async (request, reply) => {
      // Ownership FIRST, in its own single-condition read: `revokeMandate`
      // takes an id and would otherwise revoke anybody's card for anybody who
      // knew one (AC5).
      await readOwnMandate(request.user.userId, request.params.id);
      return reply.code(200).send(await revokeMandate(request.params.id));
    },
  );
}
