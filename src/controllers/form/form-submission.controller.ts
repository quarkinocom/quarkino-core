import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { submitForm, uploadFormFieldFile } from "../../services/form/form-submission.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  recordCollection,
  requestExport,
  runExport,
} from "../../services/export/export.service.js";
import { refuseUnproducedJob, waitForTransferJob } from "../../services/export/inline-wait.js";
import { submissionsExport } from "../../services/export/definitions/submissions.export.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { toAssetDto } from "../../models/media/media-view.js";
import { withPoster } from "../../services/media/posters.js";
import { BadRequestError, MediaTooLargeError } from "../../utils/app-error.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { safeFilename } from "../media/media.controller.js";
import {
  getSubmissionForAdmin,
  openSubmissionFile,
  listSubmissionsForAdmin,
  markSubmissionRead,
  replyToSubmission,
  updateSubmissionStatus,
} from "../../services/form/form-submission-admin.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import type {
  ListSubmissionsQuery,
  MarkReadBody,
  ReplyBody,
  SubmitFormBody,
  UpdateStatusBody,
} from "../../models/form/form-submission.types.js";

// ---- public ----

export async function postSubmission(
  request: FastifyRequest<{ Params: { slug: string }; Body: SubmitFormBody }>,
  reply: FastifyReply,
) {
  const result = await submitForm({
    slug: request.params.slug,
    storefront: storefrontReadScope(request),
    values: request.body.values,
    userId: request.authUserId,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    locale: await resolveRequestLocale(request),
  });
  return reply.code(201).send(result);
}

export async function postFormFieldUpload(
  request: FastifyRequest<{ Params: { slug: string; fieldKey: string } }>,
  reply: FastifyReply,
) {
  const data = await request.file();
  if (!data) {
    throw new BadRequestError({ messageKey: "media.expected_multipart" });
  }
  const body = await data.toBuffer();
  if (data.file.truncated) {
    throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
  }

  const asset = await uploadFormFieldFile({
    slug: request.params.slug,
    storefront: storefrontReadScope(request),
    fieldKey: request.params.fieldKey,
    body,
    contentType: data.mimetype,
    originalName: data.filename,
    userId: request.authUserId,
  });
  const dto = toAssetDto(await withPoster(asset), request.server.config.PUBLIC_APP_URL);
  // No address for a private file (#158): the public proxy answers it 404. `null`, as every
  // answer carrying a private asset says it (#178).
  return reply.code(201).send({
    assetId: dto.id,
    kind: dto.kind,
    isPrivate: asset.isPrivate,
    url: asset.isPrivate ? null : dto.url,
  });
}

// ---- admin ----

export async function getSubmissions(
  request: FastifyRequest<{ Querystring: ListSubmissionsQuery }>,
  reply: FastifyReply,
) {
  const query = await withLabelFilter(request.query, "submissions");
  return reply
    .code(200)
    .send(await listSubmissionsForAdmin(query, request.adminUser!.organization.id));
}

export async function getSubmission(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const submission = await getSubmissionForAdmin(
    request.params.id,
    request.adminUser!.organization.id,
  );
  const labels = await labelsVisibleOn(request.adminUser!.id, "submissions", request.params.id);
  return reply.code(200).send({ submission, labels });
}

/** A lead's attached file, as a forced download under its own type (F-222). */
export async function getSubmissionFile(
  request: FastifyRequest<{ Params: { id: string; assetId: string } }>,
  reply: FastifyReply,
) {
  const asset = await openSubmissionFile(
    request.params.id,
    request.params.assetId,
    request.adminUser!.organization.id,
    request.adminUser!.id,
  );
  const object = await storageForTarget(asset.storageTarget).getObject(asset.storageKey);
  return reply
    .header("Content-Disposition", `attachment; filename="${safeFilename(asset.originalName)}"`)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "private, no-store")
    .type(object.contentType ?? asset.mimeType)
    .send(object.body);
}

export async function patchSubmission(
  request: FastifyRequest<{ Params: { id: string }; Body: MarkReadBody }>,
  reply: FastifyReply,
) {
  const submission = await markSubmissionRead(
    request.params.id,
    request.body.isRead,
    request.adminUser!.organization.id,
  );
  return reply.code(200).send({ submission });
}

export async function patchSubmissionStatus(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateStatusBody }>,
  reply: FastifyReply,
) {
  const { submission, from } = await updateSubmissionStatus(
    request.params.id,
    request.body.status,
    request.adminUser!.organization.id,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.SubmissionStatusChange,
      targetType: AuditTargetType.Submission,
      targetId: submission.id,
      // Both ends of the move (#907), the shape the case and UGC status audits
      // already use. `from` is the status the write replaced, read under its
      // lock: the pipeline lets any status reach any other, so the direction
      // of travel is the whole of what this row can tell an investigator.
      metadata: { from, to: request.body.status },
    },
    request.log,
  );
  return reply.code(200).send({ submission });
}

/**
 * What the audit records as the reason for this endpoint's disclosure.
 *
 * Named rather than inlined so the audit trail can be queried for it: "which
 * personal-data exports came from the legacy per-form URL rather than from an
 * operator choosing columns" is a question somebody will eventually ask.
 */
export const LEGACY_ENDPOINT_REASON =
  "Legacy per-form submissions export endpoint (M42 T42.1g) — columns are fixed by the form, " +
  "not chosen by the requester.";

/**
 * The pre-existing submissions-export URL, now served by the engine
 * (M42 T42.1g, D42.2).
 *
 * It enqueues, waits briefly, and returns the FILE when the job finished inside
 * that window — so an integration that has always received a CSV keeps
 * receiving one for the sizes it has always sent. A form that has outgrown the
 * window gets 202 and the job to poll, which is the case that used to hold the
 * connection open until the request timed out and produce nothing at all.
 *
 * The synchronous builder is gone. Two paths would diverge, and the one nobody
 * was looking at would be the one with no bound.
 */
export async function getFormSubmissionsExport(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const grants = admin.grants;
  // 🔴 Whether THIS caller's file will carry personal columns (#848, #1074).
  //
  // The reason below was supplied unconditionally, and the engine refuses a
  // reason for an export that carries no personal columns — deliberately, so
  // that a field is never sometimes-recorded-sometimes-dropped. An operator
  // without `personal_data:export` therefore got
  //
  //   400 "This export carries no personal columns, so it takes no reason."
  //
  // for an export they did not configure, about a reason they did not supply:
  // the comment below promises "the impersonal set rather than a refusal", and
  // the refusal it produced was less actionable than the 403 it set out to
  // avoid. #1074 is the same 400, reached as an `editor` — the only narrow role
  // that can get to this URL at all.
  //
  // Two mechanisms, each right alone, contradicting each other in combination.
  // The endpoint is the one that has to yield, because the engine's rule is
  // about what a REQUESTER states and here the requester is a URL.
  const takesPersonalColumns = permissionGranted(
    grants,
    submissionsExport.personalColumnPermission ?? "",
  );
  const job = await requestExport(
    {
      definitionKey: submissionsExport.key,
      format: "csv",
      // The columns this caller may take. An operator without the personal
      // capability gets the impersonal set rather than a refusal — this URL has
      // always simply returned a file, and turning it into a 403 for everybody
      // who does not hold a capability invented today would break it for its
      // existing callers.
      columns: null,
      filters: { formId: request.params.id },
      savedViewId: null,
      // No view is cited here, so the ROLE-scoped visibility question does not
      // arise. Stated rather than defaulted, so a later path that DOES cite one
      // has to answer it.
      requesterRoleIds: [],
      presetId: null,
      // A STATED reason, supplied by the endpoint rather than by a person, and
      // this is the one place in the milestone where that is right.
      //
      // D42.4 requires a reason whenever personal columns leave, and this URL
      // has always returned the submitter's name, address and phone — it is a
      // per-form disclosure that predates the decision. An operator holding
      // `personal_data:export` would otherwise get a 400 asking them to justify
      // an endpoint they did not choose the columns of, and the two ways out
      // are worse: dropping the contact columns would silently change what this
      // URL has always returned, and leaving it unreasoned would put an
      // unexplained disclosure in the Art. 30 record.
      //
      // So the audit entry says truthfully where the disclosure came from. That
      // is more use to an investigator than a free-text box a human types
      // "export" into, which is the friction D42.4 explicitly did not want.
      reason: takesPersonalColumns ? LEGACY_ENDPOINT_REASON : null,
      requestedIp: request.ip,
    },
    { id: admin.id, organizationId: admin.organization.id, grants },
  );

  // Run it inline. This endpoint is answering NOW if it can, and the worker
  // would be a second process the caller cannot wait for.
  await runExport(job.id, { id: admin.id, organizationId: admin.organization.id, grants });
  const settled = await waitForTransferJob(job.id);

  if (settled?.status === "READY" && settled.objectKey) {
    await recordCollection(settled, admin.id);
    const object = await storageForTarget(settled.storageTarget).getObject(settled.objectKey);
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header(
        "content-disposition",
        `attachment; filename="${settled.fileName ?? "submissions.csv"}"`,
      )
      .code(200)
      .send(object.body);
  }

  // A job that FAILED or was cancelled is finished, and there is no file to
  // poll for (#1143). Only one still running answers 202, and the caller polls
  // `/admin/exports/jobs/:id`, the same handle every other export uses.
  refuseUnproducedJob(settled);
  return reply.code(202).send({
    job: {
      id: job.id,
      status: settled?.status ?? job.status,
      progress: settled?.progress ?? 0,
    },
  });
}

export async function postSubmissionReply(
  request: FastifyRequest<{ Params: { id: string }; Body: ReplyBody }>,
  reply: FastifyReply,
) {
  // authenticateAdmin ran jwtVerify, so request.user.userId is the admin's id.
  const submission = await replyToSubmission(
    request.params.id,
    request.user.userId,
    request.body.body,
    request.adminUser!.organization.id,
  );
  return reply.code(201).send({ submission });
}
