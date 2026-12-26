import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import { AuditAction, recordAudit } from "../../services/audit/audit.service.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  mintDownloadToken,
  redeemDownloadToken,
  reviewCaseDocument,
} from "../../services/case/case-document.service.js";
import {
  assignCaseToAdmin,
  changeCaseStatus,
  getCaseForAdminView,
  listCaseAssignees,
  listCasesForAdminView,
  listPendingDocumentsForAdminView,
} from "../../services/case/case-admin.service.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { safeFilename } from "../media/media.controller.js";
import { isServableToAuthorised } from "../../services/media/scan/resolution.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { caseListContract } from "../../models/case/case.schemas.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../../services/settings/report-settings.js";

/** The admin case queue's querystring: the contract's dimensions plus its own. */
export interface AdminCaseListQuery extends ListQueryInput {
  status?: string;
  contentTypeId?: string;
  assignedToId?: string;
  /** Sent in and not finished, as the menu's badge counts. */
  waiting?: boolean;
}

/** List cases for the CRM (cases:manage), with optional filters + pagination. */
export async function getAdminCases(
  request: FastifyRequest<{
    Querystring: AdminCaseListQuery;
  }>,
  reply: FastifyReply,
) {
  const q = request.query;
  // The contract resolves the sort, the date ranges, the id set and the owner
  // filter into ONE predicate, and refuses an unsupported sort or an
  // unparseable date rather than quietly ignoring it (#544, #558, #560). It
  // also replaces the hand-rolled clamp this used to carry.
  const dateContext = q.dateCalendar !== undefined ? await listDateContext() : undefined;
  const narrowed = await withLabelFilter(q, "cases", request.adminUser!.id);
  const { where, orderBy, page } = caseListContract.resolve(narrowed, dateContext);
  const result = await listCasesForAdminView({
    organizationId: request.adminUser!.organization.id,
    reach: adminAccess(request.adminUser!, "cases.list"),
    ...(q.status ? { status: q.status } : {}),
    ...(q.contentTypeId ? { contentTypeId: q.contentTypeId } : {}),
    ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
    ...(q.waiting ? { waiting: true } : {}),
    list: { where, orderBy },
    skip: page.skip,
    take: page.take,
  });
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ ...result, ...pageMeta(result.total, page) });
}

/** A single case's full detail for the CRM (cases:manage). */
export async function getAdminCase(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const detail = await getCaseForAdminView(
    request.params.id,
    adminAccess(request.adminUser!, "cases.view"),
  );
  const labels = await labelsVisibleOn(request.adminUser!.id, "cases", request.params.id);
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ ...detail, labels });
}

/** Change a case's status (cases:manage) — config-guarded, notifies the owner. */
export async function patchAdminCaseStatus(
  request: FastifyRequest<{ Params: { id: string }; Body: { status: string; note?: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const updated = await changeCaseStatus(
    { id: admin.id, reach: adminAccess(admin, "cases.process") },
    request.params.id,
    request.body,
  );
  return reply.code(200).send(updated);
}

/** Assign / unassign a case to a case-managing admin (cases:manage). */
export async function getAdminCaseAssignees(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: { page: number; pageSize: number };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply.code(200).send(
    await listCaseAssignees(
      {
        id: admin.id,
        reach: adminAccess(admin, "cases.view"),
        mayAssign: permissionGranted(admin.grants, "cases.process"),
      },
      request.params.id,
      request.query,
    ),
  );
}

export async function postAdminCaseAssign(
  request: FastifyRequest<{ Params: { id: string }; Body: { assigneeId: string | null } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const updated = await assignCaseToAdmin(
    { id: admin.id, reach: adminAccess(admin, "cases.process") },
    request.params.id,
    request.body.assigneeId ?? null,
  );
  return reply.code(200).send(updated);
}

/** Admin review of a case document (cases:manage). */
export async function patchCaseDocumentReview(
  request: FastifyRequest<{
    Params: { id: string; docId: string };
    Body: { status: "approved" | "rejected"; note?: string };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const doc = await reviewCaseDocument(
    // The route's own permission, so the reach is the one it was granted (#1114).
    { id: admin.id, reach: adminAccess(admin, "cases.edit") },
    request.params.docId,
    request.body,
    // #946 — the case the URL names, which these handlers used to read and drop.
    request.params.id,
  );
  await recordAudit(
    {
      actorId: admin.id,
      action: AuditAction.CaseDocumentReviewed,
      targetType: "case_document",
      targetId: request.params.docId,
      metadata: {
        caseId: request.params.id,
        status: request.body.status,
        reason: request.body.note ?? null,
      },
    },
    request.log,
  );
  return reply.code(200).send(doc);
}

/** Admin mints a download token for any case document (cases:manage). */
export async function postAdminCaseDocumentToken(
  request: FastifyRequest<{ Params: { id: string; docId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const grant = await mintDownloadToken(
    { id: admin.id, isCaseAdmin: true, reach: adminAccess(admin, "cases.edit") },
    request.params.docId,
    request.ip,
    request.params.id,
  );
  return reply.header("cache-control", "private, no-store").code(201).send(grant);
}

export async function getAdminCaseDocumentDownload(
  request: FastifyRequest<{
    Params: { id: string; docId: string };
    Querystring: { token?: string };
  }>,
  reply: FastifyReply,
) {
  if (!request.query.token)
    throw new BadRequestError({ messageKey: "case.download_token_required" });
  // The token names a document; the path names a case. #946: a token minted
  // under the right case must not be spendable through the wrong one, or the
  // URL is still a lie at the moment the bytes leave. Checked inside, BEFORE the
  // single-use token is spent.
  const { asset } = await redeemDownloadToken(
    request.query.token,
    request.ip,
    request.params.id,
    // #894 — the same actor shape the mint was given, so the redemption asks
    // the same access question the mint asked, at the moment the bytes leave.
    {
      id: request.adminUser!.id,
      isCaseAdmin: true,
      reach: adminAccess(request.adminUser!, "cases.view"),
    },
  );
  // The scan verdict was already read inside, before the token was spent (F-562);
  // asked again here because this is where the bytes leave, and the serving rule
  // is held at every place that reads them (T60.6).
  if (!isServableToAuthorised(asset)) {
    throw new NotFoundError({ messageKey: "media.media_not_found" });
  }
  const object = await storageForTarget(asset.storageTarget).getObject(asset.storageKey);
  return reply
    .header("Content-Disposition", `attachment; filename="${safeFilename(asset.originalName)}"`)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "private, no-store")
    .type(object.contentType ?? asset.mimeType)
    .send(object.body);
}

/** The case documents waiting for review in the acting organisation (F-246). */
export async function getPendingCaseDocuments(
  request: FastifyRequest<{
    Querystring: {
      page?: number;
      pageSize?: number;
      label?: string;
      status?: "pending" | "approved" | "rejected" | "any";
    };
  }>,
  reply: FastifyReply,
) {
  const page = resolvePage(request.query);
  const { labelledIds } = await withLabelFilter(
    request.query,
    "case_documents",
    request.adminUser!.id,
  );
  const result = await listPendingDocumentsForAdminView(
    adminAccess(request.adminUser!, "cases.list"),
    page,
    labelledIds,
    request.query.status,
  );
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ ...result, ...pageMeta(result.total, page) });
}
