import type { FastifyReply, FastifyRequest } from "fastify";
import {
  auditVocabulary,
  getAuditLogForAdmin,
  listAuditLogsForAdmin,
} from "../../services/audit/audit.service.js";
import { auditReachOf } from "../../services/authz/admin-access.js";
import type { OrgReach } from "../../services/authz/org-reach.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { withActionLabel } from "../../services/audit/labels.js";

/** This operator's reach over the log with the route's permission (#1113). */
function auditReach(request: FastifyRequest, permission = "audit.list"): OrgReach {
  const admin = request.adminUser!;
  return auditReachOf({ organizationId: admin.organization.id, grants: admin.grants }, permission);
}

export async function getAuditLogs(
  request: FastifyRequest<{
    Querystring: {
      actorId?: string;
      action?: string;
      targetType?: string;
      targetId?: string;
      page?: number;
      pageSize?: number;
    };
  }>,
  reply: FastifyReply,
) {
  const page = await listAuditLogsForAdmin(request.query, auditReach(request));
  // Each action named in the language of the request (#20 D14).
  const locale = await resolveRequestLocale(request);
  return reply
    .code(200)
    .send({ ...page, logs: page.logs.map((log) => withActionLabel(log, locale)) });
}

export async function getAuditActions(request: FastifyRequest, reply: FastifyReply) {
  const vocabulary = auditVocabulary();
  const locale = await resolveRequestLocale(request);
  const actionLabels = vocabulary.actions.map((action) => withActionLabel({ action }, locale));
  return reply.code(200).send({ ...vocabulary, actionLabels });
}

export async function getAuditLogById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  // The reach of `audit.view`, with the root's reading everything, exactly as
  // the list's does: one entry is no wider a door than the page it is on.
  const log = await getAuditLogForAdmin(request.params.id, auditReach(request, "audit.view"));
  return reply.code(200).send({ log: withActionLabel(log, await resolveRequestLocale(request)) });
}
