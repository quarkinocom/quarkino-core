import type { FastifyReply, FastifyRequest } from "fastify";
import { getAuditLogForAdmin, listAuditLogsForAdmin } from "../../services/audit/audit.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import type { OrgReach } from "../../services/authz/org-reach.js";

/**
 * How far this operator's audit list reaches (#1113): every row at the root
 * organisation — the instance's own view (T33.5a) — and the `audit.list`
 * grant's reach anywhere else, which is the acting organisation unless the
 * grant says `@all_orgs`.
 */
function auditReach(request: FastifyRequest, permission = "audit.list"): OrgReach {
  const admin = request.adminUser!;
  const access = adminAccess(admin, permission);
  return admin.organization.isRoot
    ? { organizationId: access.organizationId, orgScope: "all_orgs" }
    : { organizationId: access.organizationId, orgScope: access.orgScope };
}

export async function getAuditLogs(
  request: FastifyRequest<{
    Querystring: {
      actorId?: string;
      action?: string;
      targetType?: string;
      page?: number;
      pageSize?: number;
    };
  }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listAuditLogsForAdmin(request.query, auditReach(request)));
}

export async function getAuditLogById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  // The reach of `audit.view`, with the root's reading everything, exactly as
  // the list's does: one entry is no wider a door than the page it is on.
  const log = await getAuditLogForAdmin(request.params.id, auditReach(request, "audit.view"));
  return reply.code(200).send({ log });
}
