import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  getDelivery,
  listDeliveries,
  type ListDeliveriesQuery,
} from "../../services/notifications/delivery-admin.service.js";

export async function getAdminDeliveries(
  request: FastifyRequest<{ Querystring: ListDeliveriesQuery }>,
  reply: FastifyReply,
) {
  const result = await listDeliveries(
    request.query,
    adminAccess(request.adminUser!, "notifications.list"),
  );
  return reply.header("cache-control", "private, no-store").code(200).send(result);
}

export async function getAdminDeliveryById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const delivery = await getDelivery(
    request.params.id,
    adminAccess(request.adminUser!, "notifications.view"),
  );
  return reply.header("cache-control", "private, no-store").code(200).send({ delivery });
}
