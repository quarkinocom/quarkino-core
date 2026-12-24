import type { FastifyReply, FastifyRequest } from "fastify";
import { adminSearch } from "../../services/admin-search/admin-search.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { speaksForTheInstance } from "../../services/authz/org-reach.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";

/**
 * GET /admin/search — capability-scoped global search across back-office
 * resources, returning panel deep-links. Any authenticated admin may call it;
 * each provider is gated inside the service, so results only include resources
 * the admin may reach. Responses are `private` (per-admin capability scope).
 */
export async function getAdminSearch(
  request: FastifyRequest<{ Querystring: { q?: string; types?: string; limit?: number } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await adminSearch(
    request.query,
    admin.capabilities,
    viewerForAdmin(admin),
    admin.organization.id,
    speaksForTheInstance(adminAccess(admin, "users.view")),
  );
  return reply.header("cache-control", "private, no-store").code(200).send(result);
}
