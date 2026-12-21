import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  listMemberships,
  type ListMembershipsQuery,
} from "../../services/membership/admin-subscription.service.js";
import {
  grantMembership,
  listSubscriptionsFor,
  recordUsage,
  revokeMembership,
  type GrantActor,
} from "../../services/membership/grant.service.js";

/**
 * A customer's memberships, as an operator grants and revokes them
 * (M48 T48.1d, #1279). The service audits both acts and tells the customer,
 * with the reason; this layer only says who is acting, and for which
 * permission, so the organisation reach is the route's own.
 */

type CustomerParams = { userId: string };
type SubscriptionParams = { userId: string; subscriptionId: string };

function actor(request: FastifyRequest, permission: string): GrantActor {
  return { id: request.adminUser!.id, ...adminAccess(request.adminUser!, permission) };
}

export async function getCustomerMemberships(
  request: FastifyRequest<{ Params: CustomerParams }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await listSubscriptionsFor(actor(request, "subscriptions.list"), {
      userId: request.params.userId,
    }),
  );
}

export async function postCustomerMembership(
  request: FastifyRequest<{
    Params: CustomerParams;
    Body: { planId: string; reason: string; endsAt?: string | null };
  }>,
  reply: FastifyReply,
) {
  const { planId, reason, endsAt } = request.body;
  const result = await grantMembership(actor(request, "subscriptions.process"), {
    userId: request.params.userId,
    planId,
    reason,
    ...(endsAt !== undefined ? { endsAt: endsAt === null ? null : new Date(endsAt) } : {}),
  });
  return reply.code(201).send(result);
}

export async function postCustomerMembershipRevoke(
  request: FastifyRequest<{ Params: SubscriptionParams; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await revokeMembership(
      actor(request, "subscriptions.process"),
      request.params.subscriptionId,
      request.body.reason,
      // THIS customer's: another's, named under this path, is not found.
      request.params.userId,
    ),
  );
}

export async function postCustomerMembershipUsage(
  request: FastifyRequest<{
    Params: SubscriptionParams;
    Body: { amount: number; reason: string; idempotencyKey: string };
  }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(
    await recordUsage(actor(request, "subscriptions.process"), {
      userId: request.params.userId,
      subscriptionId: request.params.subscriptionId,
      ...request.body,
    }),
  );
}

/** Every customer's memberships, in the acting organisation (#1470 D8). */
export async function getAdminMemberships(
  request: FastifyRequest<{ Querystring: ListMembershipsQuery }>,
  reply: FastifyReply,
) {
  const { organizationId, orgScope } = adminAccess(request.adminUser!, "subscriptions.list");
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send(await listMemberships(request.query, { organizationId, orgScope }));
}
