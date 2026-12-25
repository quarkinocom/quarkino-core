import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getWorkflowForAdmin,
  removeOrderState,
  removeOrderTransition,
  saveOrderState,
  saveOrderTransition,
  type OrderStateWrite,
  type OrderTransitionWrite,
} from "../../services/order/workflow/workflow-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";

/**
 * The order-workflow admin surface (M29 T29.13). Reading it is `orders:manage`
 * (an order screen needs the state list to render); EDITING it is
 * `settings:manage`, because rewiring the lifecycle is a configuration change,
 * not day-to-day order work.
 */

function audit(request: FastifyRequest, action: AuditActionValue, targetId: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.Setting,
      targetId,
    },
    request.log,
  );
}

export async function getOrderWorkflow(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await getWorkflowForAdmin(await resolveRequestLocale(request)));
}

export async function putOrderState(
  request: FastifyRequest<{ Body: OrderStateWrite }>,
  reply: FastifyReply,
) {
  const state = await saveOrderState(request.body);
  await audit(request, AuditAction.OrderWorkflowChange, `order-state:${state.key}`);
  return reply.code(200).send(await getWorkflowForAdmin(await resolveRequestLocale(request)));
}

export async function deleteOrderStateRoute(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  await removeOrderState(request.params.key);
  await audit(request, AuditAction.OrderWorkflowChange, `order-state:${request.params.key}`);
  return reply.code(200).send(await getWorkflowForAdmin(await resolveRequestLocale(request)));
}

export async function putOrderTransition(
  request: FastifyRequest<{ Body: OrderTransitionWrite }>,
  reply: FastifyReply,
) {
  const transition = await saveOrderTransition(request.body);
  await audit(request, AuditAction.OrderWorkflowChange, `order-transition:${transition.key}`);
  return reply.code(200).send(await getWorkflowForAdmin(await resolveRequestLocale(request)));
}

export async function deleteOrderTransitionRoute(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  await removeOrderTransition(request.params.key);
  await audit(request, AuditAction.OrderWorkflowChange, `order-transition:${request.params.key}`);
  return reply.code(200).send(await getWorkflowForAdmin(await resolveRequestLocale(request)));
}
