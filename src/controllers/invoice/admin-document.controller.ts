import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  downloadFiscalDocument,
  getFiscalDocument,
  listFiscalDocuments,
  requestFiscalDocumentRender,
  type ListFiscalDocumentsQuery,
} from "../../services/invoice/admin-document.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

const noStore = (reply: FastifyReply) => reply.header("cache-control", "private, no-store");

/** The documents belong to the order, so the reach is the order's own permission. */
const reach = (request: FastifyRequest, permission: string) =>
  adminAccess(request.adminUser!, permission);

export async function getAdminFiscalDocuments(
  request: FastifyRequest<{ Querystring: ListFiscalDocumentsQuery }>,
  reply: FastifyReply,
) {
  const result = await listFiscalDocuments(request.query, reach(request, "orders.list"));
  return noStore(reply).code(200).send(result);
}

export async function getAdminFiscalDocumentById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const document = await getFiscalDocument(request.params.id, reach(request, "orders.view"));
  return noStore(reply).code(200).send({ document });
}

export async function getAdminFiscalDocumentPdf(
  request: FastifyRequest<{ Params: { id: string }; Querystring: { locale?: string } }>,
  reply: FastifyReply,
) {
  const result = await downloadFiscalDocument(
    request.params.id,
    reach(request, "orders.view"),
    request.query.locale ?? (await resolveRequestLocale(request)),
  );
  if (result.kind === "file") {
    return noStore(reply)
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${result.fileName}"`)
      .code(200)
      .send(result.pdf);
  }
  // Not finished, or failed: asking again re-queues, so 202 and the state is
  // the whole retry contract, as on the customer's download.
  return noStore(reply).code(202).send({ render: result.render });
}

export async function postAdminFiscalDocumentRender(
  request: FastifyRequest<{ Params: { id: string }; Body: { locale?: string } | undefined }>,
  reply: FastifyReply,
) {
  const { render, queued, documentId, documentNumber } = await requestFiscalDocumentRender(
    request.params.id,
    reach(request, "orders.edit"),
    request.body?.locale ?? (await resolveRequestLocale(request)),
  );
  if (queued) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.FiscalDocumentRenderRequested,
        targetType: AuditTargetType.LegalDocument,
        targetId: documentId,
        metadata: { documentNumber, locale: render.locale, calendar: render.calendar },
      },
      request.log,
    );
  }
  return noStore(reply)
    .code(render.status === "READY" ? 200 : 202)
    .send({ render });
}
