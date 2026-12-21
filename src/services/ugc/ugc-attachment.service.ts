import { isFeatureEnabled } from "../features/feature-state.js";
import { findReadableEntry } from "../../modules/content/public/readers.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { acceptUpload } from "../media/media.service.js";
import { POLICY_KEY } from "../media/policy-defaults.js";
import { ugcAttachmentIntent } from "../media/asset-intent.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { assertUgcEnabled, resolveCollectionPlan } from "./ugc-config.service.js";
import type { UgcActor } from "./ugc-post.service.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  UnsupportedMediaError,
} from "../../utils/app-error.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * A UGC attachment upload (M24 T24.3). Mirrors the M22 case-document posture: a
 * private RAW asset (never the public /media proxy until an approved post exposes
 * it), gated by the content type's `config.ugc.attachmentMime` (falling back to
 * the site document policy), size, and a magic-byte check. Returns just the id
 * the poster then references from their comment/review.
 */
export async function uploadUgcAttachment(
  ctx: { type: string; slug: string; locale?: string; storefront?: string | null },
  actor: UgcActor,
  file: { filename: string; mimeType: string; body: Buffer },
) {
  // 🔒 F-085 — an attachment exists only to be referenced by a comment or a
  // review, so with both switched off there is nothing to attach it to, and
  // the upload is the same 404 those two routes give. It took files from
  // guests regardless.
  const [comments, reviews] = await Promise.all([
    isFeatureEnabled("comments"),
    isFeatureEnabled("reviews"),
  ]);
  if (!comments && !reviews) throw new NotFoundError({ messageKey: "feature.not_found" });

  const type = await findContentTypeByKey(ctx.type);
  if (!type || !type.isActive) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const config = assertUgcEnabled(type.config);

  const plan = resolveCollectionPlan(config, actor);
  if (!plan.canPost) {
    if (plan.denyReason === "login_required") {
      throw new UnauthorizedError({ messageKey: "ugc.you_must_be_signed_in_to" });
    }
    throw new ForbiddenError({ messageKey: "ugc.posting_is_not_allowed_here" });
  }
  if (!plan.fields.some((f) => f.key === "attachment")) {
    throw new BadRequestError({ messageKey: "ugc.attachments_aren_t_accepted_here" });
  }

  // 🔒 The reader's own gate (F-054): a members-only entry, or another shop's,
  // is the same 404 as one that does not exist.
  const entry = await findReadableEntry(type.id, ctx.slug, await localeOrDefault(ctx.locale), {
    userId: actor.userId ?? null,
    storefront: ctx.storefront ?? null,
  });
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  // A per-type allow-list (config.ugc.attachmentMime) still narrows what this
  // one type accepts; the SIZE, the byte sniff and the private flag are the
  // policy's, which is why they are no longer written out here (M36 T36.1c).
  if (config.attachmentMime?.length && !config.attachmentMime.includes(file.mimeType)) {
    throw new UnsupportedMediaError({
      messageKey: "ugc.attachment_type_not_allowed",
      params: { type: file.mimeType },
    });
  }

  const asset = await acceptUpload({
    // The entry's organisation, for the reason the post itself takes it from
    // there (#707): a visitor has no acting organisation, and the attachment
    // belongs where the thing it is attached to does.
    organizationId: entry.organizationId,
    body: file.body,
    contentType: file.mimeType,
    originalName: file.filename,
    createdById: actor.userId ?? undefined,
    // What this upload is FOR (#910/#898): this entry, so that an attachment
    // cannot be referenced from a comment on a different one, and so that an
    // asset uploaded through any OTHER door — a case document, a data export —
    // can never be referenced from a comment at all.
    uploadIntent: ugcAttachmentIntent(entry.id),
    // The `ugc_attachment` policy is private, so an attachment is still never
    // public until an approved post exposes it (Q12) — the flag now lives on
    // the policy an operator can see rather than in a literal here.
    policyKey: config.uploadPolicyKey ?? POLICY_KEY.UgcAttachment,
  });
  await recordAudit({
    actorId: actor.userId ?? undefined,
    action: AuditAction.UgcAttachmentUploaded,
    targetType: "asset",
    targetId: asset.id,
    metadata: { entryId: entry.id },
  });
  return { assetId: asset.id, mimeType: asset.mimeType, originalName: asset.originalName };
}
