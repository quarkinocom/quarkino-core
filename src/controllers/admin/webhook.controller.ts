import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  createWebhookSubscription,
  deleteWebhookSubscription,
  getWebhookSubscription,
  listWebhookDeliveries,
  listWebhookEvents,
  listWebhookSubscriptions,
  resendWebhookDelivery,
  rotateWebhookSecret,
  sendTestWebhook,
  updateWebhookSubscription,
  type CreateWebhookSubscriptionInput,
  type UpdateWebhookSubscriptionInput,
  type WebhookDeliveryListQuery,
  type WebhookSubscriptionView,
} from "../../services/webhooks/subscriptions.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Webhook subscriptions at the desk (#1246 T5, T6).
 *
 * Every write is audited. 🔒 An entry names the receiver by its host and
 * never by its URL, which may carry the receiver's token, and holds no secret.
 */

/** What an audit entry says of a subscription. */
const described = (subscription: WebhookSubscriptionView) => ({
  host: new URL(subscription.url).host,
  events: subscription.events,
  enabled: subscription.enabled,
});

export async function getWebhookSubscriptions(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.list");
  return reply.code(200).send(await listWebhookSubscriptions(reach, request.query));
}

export async function getWebhookSubscriptionById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.view");
  return reply.code(200).send(await getWebhookSubscription(reach, request.params.id));
}

export async function postWebhookSubscription(
  request: FastifyRequest<{ Body: CreateWebhookSubscriptionInput }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.create");
  const result = await createWebhookSubscription(reach, request.body, request.adminUser!.id);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.WebhookSubscriptionCreated,
      targetType: AuditTargetType.WebhookSubscription,
      targetId: result.webhookSubscription.id,
      metadata: described(result.webhookSubscription),
    },
    request.log,
  );
  // The one response the secret is in. Nothing between here and the operator
  // may keep a copy.
  return reply.header("cache-control", "no-store").code(201).send(result);
}

export async function patchWebhookSubscription(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateWebhookSubscriptionInput }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.edit");
  const { changed, ...result } = await updateWebhookSubscription(
    reach,
    request.params.id,
    request.body,
  );
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.WebhookSubscriptionUpdated,
      targetType: AuditTargetType.WebhookSubscription,
      targetId: result.webhookSubscription.id,
      metadata: { ...described(result.webhookSubscription), changed },
    },
    request.log,
  );
  return reply.code(200).send(result);
}

export async function deleteWebhookSubscriptionById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.destroy");
  const gone = await deleteWebhookSubscription(reach, request.params.id);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.WebhookSubscriptionDeleted,
      targetType: AuditTargetType.WebhookSubscription,
      targetId: gone.id,
      metadata: described(gone),
    },
    request.log,
  );
  return reply.code(204).send();
}

export async function getWebhookDeliveries(
  request: FastifyRequest<{ Params: { id: string }; Querystring: WebhookDeliveryListQuery }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.view");
  return reply.code(200).send(await listWebhookDeliveries(reach, request.params.id, request.query));
}

export async function postWebhookDeliveryResend(
  request: FastifyRequest<{ Params: { id: string; deliveryId: string } }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.edit");
  const { webhookDelivery, subscription } = await resendWebhookDelivery(
    reach,
    request.params.id,
    request.params.deliveryId,
  );
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.WebhookDeliveryResent,
      targetType: AuditTargetType.WebhookSubscription,
      targetId: subscription.id,
      metadata: {
        host: new URL(subscription.url).host,
        deliveryId: webhookDelivery.id,
        eventId: webhookDelivery.eventId,
        eventKey: webhookDelivery.eventKey,
        resends: webhookDelivery.resends,
      },
    },
    request.log,
  );
  return reply.code(202).send({ webhookDelivery });
}

export async function postWebhookSecretRotation(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { expirePrevious?: boolean } | undefined;
  }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.edit");
  const expirePrevious = request.body?.expirePrevious === true;
  const result = await rotateWebhookSecret(reach, request.params.id, { expirePrevious });
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.WebhookSecretRotated,
      targetType: AuditTargetType.WebhookSubscription,
      targetId: result.webhookSubscription.id,
      metadata: { host: new URL(result.webhookSubscription.url).host, expirePrevious },
    },
    request.log,
  );
  // The one response the new secret is in, as with the one that made the first.
  return reply.header("cache-control", "no-store").code(200).send(result);
}

export async function postWebhookTest(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const reach = adminAccess(request.adminUser!, "webhooks.edit");
  const { webhookDelivery, subscription } = await sendTestWebhook(reach, request.params.id);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.WebhookTestSent,
      targetType: AuditTargetType.WebhookSubscription,
      targetId: subscription.id,
      metadata: {
        host: new URL(subscription.url).host,
        deliveryId: webhookDelivery.id,
        eventId: webhookDelivery.eventId,
      },
    },
    request.log,
  );
  return reply.code(202).send({ webhookDelivery });
}

export async function getWebhookEvents(request: FastifyRequest, reply: FastifyReply) {
  const reach = adminAccess(request.adminUser!, "webhooks.view");
  return reply.code(200).send(listWebhookEvents(reach));
}
