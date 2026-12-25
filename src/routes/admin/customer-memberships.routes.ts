import type { FastifyInstance } from "fastify";
import { ownPersonOnly } from "../../plugins/instance-guard.js";
import {
  getCustomerMemberships,
  postCustomerMembership,
  postCustomerMembershipRevoke,
  postCustomerMembershipUsage,
} from "../../controllers/admin/admin-customer-membership.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  customerMembershipParamsSchema,
  customerSubscriptionParamsSchema,
  grantMembershipBodySchema,
  recordUsageBodySchema,
  recordUsageResponseSchema,
  revokeMembershipBodySchema,
  subscriptionListResponseSchema,
  subscriptionResponseEnvelopeSchema,
} from "../../models/membership/plan.schemas.js";

/**
 * Giving a customer a membership without payment, and taking it back
 * (M48 T48.1d, #1279).
 *
 * The service shipped with M48 and no route reached it, so a granted membership
 * could be made only in the database by hand, and the product overview's
 * "purchased or granted by an operator" was half true. On the customer surface
 * beside their groups (`/admin/commerce/customers/:userId/...`), because a
 * module's operator surface does not live in the kernel's `/admin/users`.
 *
 * Its own permission, `subscriptions.process`, and not the plans' own: whoever
 * may edit the price list must not thereby be able to hand themselves the top
 * tier for nothing (T48.1d). Reading is `subscriptions.list`. Both ends are
 * audited and the customer is told, with the reason, by the service.
 *
 * The revoke is a POST to `/revoke` and not a DELETE: it carries a required
 * reason, and "a client SHOULD NOT generate content in a DELETE request"
 * unless the origin says it is supported (RFC 9110 §9.3.5); and the
 * membership is not deleted, it is CANCELLED and kept as the record.
 */
export default function adminCustomerMembershipRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-memberships";
  const sec = [{ cookieAuth: [] }];
  const read = [
    fastify.requirePermission(
      "subscriptions.list",
      "GET /admin/commerce/customers/:userId/memberships",
    ),
    ownPersonOnly("subscriptions.list"),
  ];
  const grant = [
    fastify.requirePermission(
      "subscriptions.process",
      "POST /admin/commerce/customers/:userId/memberships",
    ),
    ownPersonOnly("subscriptions.process"),
  ];
  const usage = [
    fastify.requirePermission(
      "subscriptions.process",
      "POST /admin/commerce/customers/:userId/memberships/:subscriptionId/usage",
    ),
    ownPersonOnly("subscriptions.process"),
  ];
  const revoke = [
    fastify.requirePermission(
      "subscriptions.process",
      "POST /admin/commerce/customers/:userId/memberships/:subscriptionId/revoke",
    ),
    ownPersonOnly("subscriptions.process"),
  ];

  fastify.get<{ Params: { userId: string } }>(
    "/customers/:userId/memberships",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "A customer's memberships, bought and granted",
        operationId: "listCustomerMemberships",
        description:
          "Every membership the customer holds or held on this organisation's plans, newest " +
          "first, each with its `source`: `PURCHASED` through an order, or `GRANTED` by an " +
          "operator.",
        security: sec,
        params: customerMembershipParamsSchema,
        response: {
          200: subscriptionListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getCustomerMemberships,
  );

  fastify.post<{
    Params: { userId: string };
    Body: { planId: string; reason: string; endsAt?: string | null };
  }>(
    "/customers/:userId/memberships",
    {
      onRequest: grant,
      schema: {
        tags: [tag],
        summary: "Grant a customer a membership without payment",
        operationId: "grantCustomerMembership",
        description:
          "Active at once, on the plan's term or until `endsAt`. The reason is required, " +
          "recorded on the membership and in the audit log, and sent to the customer.",
        security: sec,
        params: customerMembershipParamsSchema,
        body: grantMembershipBodySchema,
        response: {
          201: subscriptionResponseEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCustomerMembership,
  );

  fastify.post<{
    Params: { userId: string; subscriptionId: string };
    Body: { reason: string };
  }>(
    "/customers/:userId/memberships/:subscriptionId/revoke",
    {
      onRequest: revoke,
      schema: {
        tags: [tag],
        summary: "Take a membership back",
        operationId: "revokeCustomerMembership",
        description:
          "The entitlements stop at once. The membership is `CANCELLED`, not deleted: what was " +
          "given and when, and why it was taken back, stay on the record.",
        security: sec,
        params: customerSubscriptionParamsSchema,
        body: revokeMembershipBodySchema,
        response: {
          200: subscriptionResponseEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCustomerMembershipRevoke,
  );

  fastify.post<{
    Params: { userId: string; subscriptionId: string };
    Body: { amount: number; reason: string; idempotencyKey: string };
  }>(
    "/customers/:userId/memberships/:subscriptionId/usage",
    {
      onRequest: usage,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "Record use of a member's allowance",
        operationId: "recordCustomerMembershipUsage",
        description:
          "For use that happened outside the product (a download handed over at a counter, a " +
          "session attended). Takes `amount` from the allowance through the usage ledger, with " +
          "the reason and the acting operator on the row; `idempotencyKey` makes a retry take " +
          "nothing twice. 409 when less than `amount` is left or the plan has no allowance. " +
          "Crossing the low-allowance threshold (setting `membership_allowance_low_percent`, " +
          "default 20) tells the member once for the period.",
        security: sec,
        params: customerSubscriptionParamsSchema,
        body: recordUsageBodySchema,
        response: {
          200: recordUsageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCustomerMembershipUsage,
  );
}
