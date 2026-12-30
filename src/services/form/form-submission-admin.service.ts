import { scanOf } from "../../models/media/media-view.js";
import type { FormFieldType } from "../../generated/prisma/enums.js";
import { findFormBySlugForOrg } from "../../repositories/form/form.repository.js";
import {
  createReply,
  findSubmissionById,
  listSubmissions,
  setSubmissionRead,
  transitionSubmissionStatus,
  findReplyDeliveries,
  stampReplyQueued,
  REPLY_ORIGIN_TYPE,
  type SubmissionListRow,
  type SubmissionWithDetail,
} from "../../repositories/form/form-submission.repository.js";
import type {
  FormSubmissionStatus,
  NotificationDeliveryStatus,
} from "../../generated/prisma/enums.js";
import { notify } from "../notifications/notify.js";
import {
  findAssetByIdForOrg,
  findAssetsByIdsForOrg,
} from "../../repositories/media/asset.repository.js";
import { isServableToAuthorised } from "../media/scan/resolution.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { ConflictError, NotFoundError, ServiceUnavailableError } from "../../utils/app-error.js";
import { submissionListContract } from "../../models/form/form-submission.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import { resolveAdminActors, unknownActor, type ActorRef } from "../actor/actor.js";
import type {
  ListSubmissionsQuery,
  ReplyDeliveryState,
  SubmissionDetailDTO,
  SubmissionListItemDTO,
  SubmissionListResult,
  SubmissionValueDTO,
} from "../../models/form/form-submission.types.js";
import { listDateContext } from "../settings/report-settings.js";

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function parseValues(json: unknown): SubmissionValueDTO[] {
  if (!Array.isArray(json)) {
    return [];
  }
  const entries: unknown[] = json;
  const values: SubmissionValueDTO[] = [];
  for (const entry of entries) {
    if (entry && typeof entry === "object" && "key" in entry && "type" in entry) {
      const e = entry as { key: unknown; label?: unknown; type: unknown; value?: unknown };
      const key = asString(e.key);
      values.push({
        key,
        label: asString(e.label, key),
        type: asString(e.type, "TEXT") as FormFieldType,
        value: (e.value ?? null) as SubmissionValueDTO["value"],
      });
    }
  }
  return values;
}

function toListItem(row: SubmissionListRow): SubmissionListItemDTO {
  return {
    id: row.id,
    formSlug: row.form.slug,
    formTitle: row.form.title,
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    isRead: row.isRead,
    status: row.status,
    replyCount: row._count.replies,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * What the delivery log says about a reply, in the three words a panel shows
 * (#915).
 *
 * `SKIPPED` collapses into `failed` deliberately: to the operator looking at a
 * customer who never heard back, "we decided not to send it" and "we sent it
 * and it bounced" are the same actionable fact — the reply did not arrive —
 * and `deliveryError` carries which. The distinction the operator DOES need is
 * the one that was missing: queued, delivered, or neither.
 */
function replyDeliveryState(status: NotificationDeliveryStatus): ReplyDeliveryState {
  if (status === "SENT") return "delivered";
  if (status === "QUEUED") return "queued";
  return "failed";
}

/** The asset ids a lead's FILE answers name. */
function fileAssetIds(values: readonly SubmissionValueDTO[]): string[] {
  return values
    .filter((v) => v.type === "FILE" && typeof v.value === "string")
    .map((v) => v.value as string);
}

/** Where an operator opens one of a lead's files: through their own session, checked each time. */
function downloadUrlOf(submissionId: string, assetId: string): string {
  return `/admin/submissions/${submissionId}/files/${assetId}`;
}

async function toDetail(
  row: SubmissionWithDetail,
  actors: ReadonlyMap<string, ActorRef>,
): Promise<SubmissionDetailDTO> {
  const deliveries = await findReplyDeliveries(row.replies.map((r) => r.id));
  const values = parseValues(row.valuesJson);
  const assetIds = fileAssetIds(values);
  const assets = new Map(
    (assetIds.length > 0 ? await findAssetsByIdsForOrg(assetIds, row.organizationId) : []).map(
      (a) => [a.id, a],
    ),
  );
  for (const v of values) {
    if (v.type !== "FILE" || typeof v.value !== "string") continue;
    const asset = assets.get(v.value);
    v.file = asset
      ? {
          assetId: asset.id,
          name: asset.originalName,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          downloadUrl: downloadUrlOf(row.id, asset.id),
          scan: scanOf(asset),
        }
      : null;
  }
  return {
    id: row.id,
    formSlug: row.form.slug,
    formTitle: row.form.title,
    userId: row.userId,
    user: row.userId ? (actors.get(row.userId) ?? unknownActor(row.userId)) : null,
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    values,
    isRead: row.isRead,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    replies: row.replies.map((r) => {
      const delivery = deliveries.get(r.id);
      return {
        id: r.id,
        body: r.body,
        adminEmail: r.admin?.email ?? null,
        // What this row has always recorded, now under its own name (#915).
        queuedAt: r.queuedAt ? r.queuedAt.toISOString() : null,
        // What it never recorded, from the log that does.
        deliveredAt: delivery?.sentAt ? delivery.sentAt.toISOString() : null,
        deliveryState: delivery ? replyDeliveryState(delivery.status) : null,
        deliveryError: delivery?.error ?? null,
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

export async function listSubmissionsForAdmin(
  query: ListSubmissionsQuery,
  organizationId: string,
): Promise<SubmissionListResult> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = submissionListContract.resolve(query, dateContext);

  let formId: string | undefined;
  if (query.formSlug) {
    // The panel, which must see a draft to administer it, narrowed to the
    // acting organisation FIRST (F-449): a slug of another organisation's form
    // is the same 404 as one nobody has, and a form of this organisation with
    // no leads is the only empty page.
    const form = await findFormBySlugForOrg(query.formSlug, organizationId, "admin");
    if (!form) throw new NotFoundError({ messageKey: "form.form_not_found" });
    formId = form.id;
  }

  const { rows, total } = await listSubmissions(
    { formId, isRead: query.isRead, status: query.status, organizationId },
    page.skip,
    page.take,
    { where, orderBy },
  );
  return { submissions: rows.map(toListItem), ...pageMeta(total, page) };
}

async function loadDetailOr404(id: string, organizationId: string): Promise<SubmissionWithDetail> {
  const submission = await findSubmissionById(id, organizationId);
  if (!submission) {
    throw new NotFoundError({ messageKey: "form.submission_not_found" });
  }
  return submission;
}

export async function getSubmissionForAdmin(
  id: string,
  organizationId: string,
): Promise<SubmissionDetailDTO> {
  const detail = await loadDetailOr404(id, organizationId);
  return await toDetail(detail, await resolveAdminActors([detail.userId]));
}

/**
 * One file a visitor attached to a lead (F-222).
 *
 * The lead is read through the acting organisation, so another organisation's
 * lead is the same 404 as one that does not exist; and the asset must be one of
 * THIS lead's own FILE answers, so the path cannot be used to open any other
 * file by its id. A file the scan does not clear is a 404 as well: the lead's
 * audience being authorised does not make infected bytes safe. The opening is
 * recorded, since a lead's files are often somebody's papers.
 */
export async function openSubmissionFile(
  id: string,
  assetId: string,
  organizationId: string,
  actorId: string,
) {
  const detail = await loadDetailOr404(id, organizationId);
  if (!fileAssetIds(parseValues(detail.valuesJson)).includes(assetId)) {
    throw new NotFoundError({ messageKey: "form.submission_file_not_found" });
  }
  const asset = await findAssetByIdForOrg(assetId, organizationId);
  if (!asset || !isServableToAuthorised(asset)) {
    throw new NotFoundError({ messageKey: "form.submission_file_not_found" });
  }
  // A file a person sent is not opened off the record: no row, no bytes.
  await recordAudit(
    {
      actorId,
      action: AuditAction.FormSubmissionFileDownloaded,
      targetType: "form_submission",
      targetId: id,
      metadata: { assetId },
    },
    undefined,
    () => new ServiceUnavailableError({ messageKey: "form.submission_file_not_recorded" }),
  );
  return asset;
}

/** A submission the organisation holds, or 404 — the one refusal both write paths make (F-296). */
export async function checkSubmissionExists(id: string, organizationId: string): Promise<void> {
  await loadDetailOr404(id, organizationId);
}

export async function markSubmissionRead(
  id: string,
  isRead: boolean,
  organizationId: string,
): Promise<SubmissionDetailDTO> {
  await loadDetailOr404(id, organizationId);
  await setSubmissionRead(id, isRead);
  const detail = await loadDetailOr404(id, organizationId);
  return await toDetail(detail, await resolveAdminActors([detail.userId]));
}

/**
 * Moves a submission along the lead pipeline. Orthogonal to read/unread — it
 * never touches `isRead`. Any of the four statuses is reachable from any other
 * (ops can re-open a CLOSED lead or archive a NEW one).
 */
export async function updateSubmissionStatus(
  id: string,
  status: FormSubmissionStatus,
  organizationId: string,
): Promise<{ submission: SubmissionDetailDTO; from: FormSubmissionStatus }> {
  await loadDetailOr404(id, organizationId);
  // The status this write REPLACED, read under the row lock (#907): what the
  // audit records as the origin, so a re-open and a close are two different
  // rows in the log rather than two that differ only in their destination.
  const moved = await transitionSubmissionStatus(id, status);
  if (!moved) throw new NotFoundError({ messageKey: "form.submission_not_found" });
  const detail = await loadDetailOr404(id, organizationId);
  return {
    submission: await toDetail(detail, await resolveAdminActors([detail.userId])),
    from: moved.from,
  };
}

/**
 * Records an admin's reply and emails it to the submitter. The reply is
 * persisted first (so it's never lost), then the email is enqueued and the
 * reply stamped as emailed. Replying also marks the submission read.
 */
export async function replyToSubmission(
  id: string,
  adminUserId: string,
  body: string,
  organizationId: string,
): Promise<SubmissionDetailDTO> {
  const submission = await loadDetailOr404(id, organizationId);
  // A sender who gave only a phone has no address to mail. Refused before the
  // reply is kept, so the thread never shows an answer nobody was sent.
  const recipient = submission.contactEmail;
  if (!recipient) {
    throw new ConflictError({ messageKey: "form.reply_needs_an_email" });
  }

  const reply = await createReply({ submissionId: id, adminUserId, body });

  await notify(
    "form.admin_reply",
    {
      formTitle: submission.form.title,
      replyBody: body,
      submitterName: submission.contactName ?? "there",
    },
    {
      user: recipient,
      dedupeKey: `form-reply-${reply.id}`,
      // The language the submitter wrote in (F-448), as the thank-you was sent in.
      ...(submission.locale ? { locale: submission.locale } : {}),
      // What the reply's delivery outcome is read back by (#915). The dedupe
      // key cannot serve as that join — it is the last of six colon-joined
      // parts, and a leading-wildcard match cannot use its unique index.
      origin: { type: REPLY_ORIGIN_TYPE, id: reply.id },
    },
  );

  await stampReplyQueued(reply.id);
  if (!submission.isRead) {
    await setSubmissionRead(id, true);
  }

  const detail = await loadDetailOr404(id, organizationId);
  return await toDetail(detail, await resolveAdminActors([detail.userId]));
}
