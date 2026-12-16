import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  listPrivacyRequests,
  type ListPrivacyRequestsQuery,
} from "../../services/privacy/privacy-request.service.js";

export async function getAdminPrivacyRequests(
  request: FastifyRequest<{ Querystring: ListPrivacyRequestsQuery }>,
  reply: FastifyReply,
) {
  const { organizationId, orgScope } = adminAccess(request.adminUser!, "users.list");
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send(await listPrivacyRequests(request.query, { organizationId, orgScope }));
}
