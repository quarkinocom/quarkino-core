import { opensAccounts } from "../../services/authz/admin-access.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { readChangeHistory } from "../../services/history/history.service.js";
import { AuditAction, recordAudit } from "../../services/audit/audit.service.js";
import { restoreChange } from "../../services/history/restore.service.js";
import { searchChangeHistory } from "../../services/history/history-search.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/** Admin change-history reads (M37 T37.1c). */
export async function getChangeHistory(
  request: FastifyRequest<{
    Params: { targetType: string; targetId: string };
    Querystring: ListQueryInput;
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const locale = await resolveRequestLocale(request);
  const result = await readChangeHistory(
    request.params.targetType,
    request.params.targetId,
    {
      capabilities: admin.capabilities,
      organizationId: admin.organization.id,
      opensAccounts: opensAccounts(admin),
    },
    locale,
    request.query,
  );
  return (
    reply
      // A history carries values that were deliberately gated; a shared cache
      // must not be able to hand one reader another's answer.
      .header("cache-control", "private, no-store")
      .header("content-language", locale)
      .code(200)
      .send(result)
  );
}

/** Put a recorded value back (M37 T37.1d). The restore is itself a tracked change. */
export async function postRestoreChange(
  request: FastifyRequest<{
    Params: { targetType: string; targetId: string };
    Body: { changeRecordId: string; fields?: string[] };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  await restoreChange(
    {
      targetType: request.params.targetType,
      targetId: request.params.targetId,
      changeRecordId: request.body.changeRecordId,
      ...(request.body.fields ? { fields: request.body.fields } : {}),
    },
    {
      capabilities: admin.capabilities,
      organizationId: admin.organization.id,
      opensAccounts: opensAccounts(admin),
      organization: admin.organization,
    },
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.HistoryRestore,
      targetType: request.params.targetType,
      targetId: request.params.targetId,
      metadata: {
        changeRecordId: request.body.changeRecordId,
        fields: request.body.fields ?? "all",
      },
    },
    request.log,
  );
  return reply.code(200).send({ restored: true });
}

export interface HistorySearchBody {
  targetType: string;
  field: string;
  value: string;
  page?: number;
  pageSize?: number;
}

/**
 * "Who changed this field to this value" (M56 T56.6, #226).
 *
 * POST, because the value can be personal data and a query string is written to
 * places an audit log is not. The response is cached by nobody, for the same
 * reason the forward read is not.
 */
export async function postHistorySearch(
  request: FastifyRequest<{ Body: HistorySearchBody }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const locale = await resolveRequestLocale(request);
  const result = await searchChangeHistory(
    request.body,
    {
      actorId: admin.id,
      capabilities: admin.capabilities,
      organizationId: admin.organization.id,
      opensAccounts: opensAccounts(admin),
    },
    locale,
  );
  return reply
    .header("cache-control", "private, no-store")
    .header("content-language", locale)
    .code(200)
    .send(result);
}
