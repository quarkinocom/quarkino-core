import { findReadableEntry } from "../../modules/content/public/readers.js";
import { SYSTEM_VIEWER } from "../authz/visibility.js";
import {
  findContentTypeById,
  findContentTypeByKey,
} from "../../repositories/content/content-type.repository.js";
import { findEntryById } from "../../repositories/content/entry.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { findAssetById, markAssetIntentsUsed } from "../../repositories/media/asset.repository.js";
import { assetReferenceRefusal, ugcAttachmentIntent } from "../media/asset-intent.js";
import {
  createUgcPost,
  findUgcPostById,
  findUgcPostForUser,
  hasRecentDuplicate,
  listUgcPostsForUser,
  softDeleteUgcPost,
  updateUgcPostBody,
  userHasReviewOnEntry,
} from "../../repositories/ugc/ugc-post.repository.js";
import { getReviewSettings, getUgcAntiAbuseConfig } from "../settings/ugc-settings.js";
import { organizationById } from "../settings/setting-resolution.js";
import { screenBody } from "./ugc-spam.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { notify } from "../notifications/notify.js";
import {
  assertUgcEnabled,
  initialPostStatus,
  moderationOf,
  resolveCollectionPlan,
  type UgcCollectionPlan,
  type UgcViewer,
} from "./ugc-config.service.js";
import { acceptsReplyAt, depthOf } from "./thread-depth.js";
import { renderBody } from "./ugc-render.js";
import type { UgcFieldKey, UgcTypeConfig } from "../../models/content/content-relations.config.js";
import { ownUgcListContract } from "../../models/ugc/ugc.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../../utils/app-error.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { bustContentPagesForEntry } from "../../modules/content/public/pages.js";
import { listDateContext } from "../settings/report-settings.js";
import { localeOrDefault } from "../i18n/locale-settings.js";
import { isEmailShaped } from "../../utils/email.js";

/**
 * The customer authoring lifecycle for UGC (M24 T24.3): post a comment/review
 * per the resolved collection plan (a member's identity comes from the account,
 * a guest supplies the required matrix fields), edit within the window while
 * PENDING, delete own, and list own. Bodies are sanitized before storage.
 */

/** Who is posting — a signed-in member (with account identity) or a guest. */
export interface UgcActor extends UgcViewer {
  ip?: string | null;
  userAgent?: string | null;
}

export interface CreateUgcInput {
  bodySource: string;
  bodyFormat?: string;
  title?: string;
  rating?: number;
  parentId?: string;
  isPrivate?: boolean;
  attachmentAssetId?: string;
  authorName?: string;
  authorEmail?: string;
  authorMobile?: string;
  authorTel?: string;
  authorWebsite?: string;
  authorCompany?: string;
  authorCountry?: string;
}

const IDENTITY_COLUMN: Partial<Record<UgcFieldKey, keyof CreateUgcInput>> = {
  name: "authorName",
  email: "authorEmail",
  mobile: "authorMobile",
  tel: "authorTel",
  website: "authorWebsite",
  company: "authorCompany",
  country: "authorCountry",
};

/** How far back an identical body from the same author counts as a duplicate. */
const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The status shown to the author: what a CLEAN post in this configuration would
 * have had. SPAM is masked so a spammer gets no signal that their post was
 * caught (anti-oracle); every other state is honest.
 *
 * 🔒 The configuration matters, and getting it wrong inverts the mask. Under
 * `moderation: "manual"` a clean post is PENDING, so a spam post reported as
 * PENDING is indistinguishable from one. Under `"auto"` a clean post is
 * APPROVED and PENDING never happens legitimately — so reporting PENDING there
 * is not a mask at all, it is an announcement.
 *
 * So the configuration is REQUIRED (#1104). It used to be optional, with a
 * hard-coded PENDING for the caller that had none — `toOwnDTO`, which renders
 * the create response, the edit response and the author's own list — and that
 * fallback was the announcement on every auto-moderated surface. A parameter
 * that cannot be left out beats a rule policing one that can.
 *
 * 🔒 Every author-facing decision is derived from THIS, never from the stored
 * status. A branch that reads the real one re-opens the oracle from wherever it
 * sits — which is how #901 happened, in a refusal ten lines long that never
 * mentioned spam.
 */
function maskStatusForAuthor(status: string, config: Pick<UgcTypeConfig, "moderation">): string {
  return status === "SPAM" ? initialPostStatus(config) : status;
}

/**
 * A post as its own author sees it. `judgedUnder` is the configuration of the
 * type the post was written on, and it is required for the reason on
 * `maskStatusForAuthor`.
 */
function toOwnDTO(
  post: {
    id: string;
    kind: string;
    entryId: string;
    status: string;
    rating: number | null;
    title: string | null;
    bodySource: string;
    bodyHtml: string;
    bodyFormat: string;
    isPrivate: boolean;
    parentId: string | null;
    likeCount: number;
    dislikeCount: number;
    createdAt: Date;
    editedAt: Date | null;
  },
  judgedUnder: Pick<UgcTypeConfig, "moderation">,
) {
  return {
    id: post.id,
    kind: post.kind,
    entryId: post.entryId,
    status: maskStatusForAuthor(post.status, judgedUnder),
    rating: post.rating,
    title: post.title,
    bodySource: post.bodySource,
    bodyHtml: post.bodyHtml,
    bodyFormat: post.bodyFormat,
    isPrivate: post.isPrivate,
    parentId: post.parentId,
    likeCount: post.likeCount,
    dislikeCount: post.dislikeCount,
    createdAt: post.createdAt.toISOString(),
    editedAt: post.editedAt?.toISOString() ?? null,
  };
}

/** Gate posting rights, mapping the plan's deny reason to the right HTTP error. */
function assertCanPost(plan: UgcCollectionPlan): void {
  if (plan.canPost) return;
  if (plan.denyReason === "login_required") {
    throw new UnauthorizedError({ messageKey: "ugc.you_must_be_signed_in_to" });
  }
  throw new ForbiddenError({
    messageKey:
      plan.denyReason === "guests_not_allowed"
        ? "ugc.posting_requires_account"
        : "ugc.posting_closed",
  });
}

/**
 * Resolve the identity columns to persist from the collection plan + input. A
 * member's fields are taken from the account (never re-asked, D6); a guest's
 * required fields must be supplied. Throws a 422 field-map on any missing/invalid.
 */
function buildIdentity(plan: UgcCollectionPlan, input: CreateUgcInput) {
  const errors: Record<string, string> = {};
  const columns: Partial<Record<keyof CreateUgcInput, string>> = {};

  for (const field of plan.fields) {
    if (field.key === "text" || field.key === "attachment" || field.key === "title") continue;
    const column = IDENTITY_COLUMN[field.key];
    if (!column) continue;
    const raw = field.prefilled ? field.value : (input[column] as string | undefined);
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) {
      if (field.requirement === "required") errors[field.key] = "validation.required";
      continue;
    }
    if (field.key === "email" && !isEmailShaped(value)) {
      errors.email = "ugc.email_malformed";
      continue;
    }
    columns[column] = value;
  }

  // Title is part of the matrix but maps to its own column, not an author field.
  const titleField = plan.fields.find((f) => f.key === "title");
  let title: string | undefined;
  if (titleField) {
    const value = (input.title ?? "").trim();
    if (!value && titleField.requirement === "required") errors.title = "validation.required";
    else if (value) title = value;
  }

  if (Object.keys(errors).length > 0)
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  return { columns, title };
}

/** Validate a rating against the config's scale (throws 422 on a bad value). */
function assertRatingInRange(rating: number, config: UgcTypeConfig): void {
  if (!Number.isInteger(rating) || rating < 1 || rating > config.rating.scale) {
    throw new ValidationError(
      { rating: "ugc.rating_out_of_range" },
      { messageKey: "ugc.rating_out_of_range", params: { max: config.rating.scale } },
    );
  }
}

/**
 * Validate + resolve a referenced attachment asset.
 *
 * 🔴 This used to be `if (actor.userId && asset.createdById && …)` — two
 * conditional operands, each of which was a door (#898). A GUEST has no
 * `userId`, so on a type that allows guests the check was skipped entirely and
 * any private asset id in the instance could be referenced; and an asset a
 * guest uploaded has no `createdById`, so any member could claim it. The
 * sibling scenario S5 — a second MEMBER doing the same thing — was correctly
 * refused, which is exactly what made the pair look covered.
 *
 * Both sides are now one rule, shared with the form path (`asset-intent.ts`):
 * the asset must have been uploaded FOR this entry, by this actor, and not
 * already spent. The vocabulary stays this surface's own — its scenarios pin a
 * 403 for a reference that is not yours and a 400 for something that is not an
 * attachment at all.
 */
async function resolveAttachment(
  assetId: string,
  actor: UgcActor,
  entryId: string,
): Promise<string> {
  const asset = await findAssetById(assetId);
  if (!asset || !asset.isPrivate)
    throw new BadRequestError({ messageKey: "ugc.invalid_attachment" });
  if (assetReferenceRefusal(asset, ugcAttachmentIntent(entryId), actor.userId ?? null)) {
    throw new ForbiddenError({ messageKey: "ugc.that_attachment_isn_t_yours" });
  }
  return asset.id;
}

export interface CreateContext {
  type: string;
  slug: string;
  kind: "COMMENT" | "REVIEW";
  locale?: string;
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront?: string | null;
}

export async function createPost(ctx: CreateContext, actor: UgcActor, input: CreateUgcInput) {
  const type = await findContentTypeByKey(ctx.type);
  if (!type || !type.isActive) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const config = assertUgcEnabled(type.config);
  const plan = resolveCollectionPlan(config, actor);
  assertCanPost(plan);

  // 🔒 The reader's own gate (F-054): a members-only entry, or another shop's,
  // is the same 404 as one that does not exist.
  const entry = await findReadableEntry(type.id, ctx.slug, await localeOrDefault(ctx.locale), {
    userId: actor.userId ?? null,
    storefront: ctx.storefront ?? null,
  });
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  // Body is mandatory (the matrix guarantees `text` is never "off"), but for a
  // rating-only review where the shop accepts one: a signed-in customer's
  // rating with no title and no text. Signed in, because the one-review-per-
  // account rule is what keeps a text-free rating from being cast twice, and
  // a guest has no account for it to hold.
  const bodySource = (input.bodySource ?? "").trim();
  const ratingOnly =
    !bodySource &&
    ctx.kind === "REVIEW" &&
    typeof input.rating === "number" &&
    !(input.title ?? "").trim() &&
    Boolean(actor.userId) &&
    (await getReviewSettings()).ratingOnly;
  if (!bodySource && !ratingOnly) {
    // A review's schema no longer refuses a missing body, so the service names
    // the field the schema named, and a client reads the same refusal as before.
    const field = ctx.kind === "REVIEW" ? "bodySource" : "text";
    throw new ValidationError(
      { [field]: "validation.required" },
      { messageKey: "validation.failed" },
    );
  }

  const { columns, title } = buildIdentity(plan, input);

  // Rating: required for a review, optional for a comment; validated when present.
  let rating: number | null = null;
  // A rating is only taken where the type counts one: not on a comment, not where
  // `rating.enabled` is off (F-377).
  if (input.rating !== undefined && (ctx.kind !== "REVIEW" || !config.rating.enabled)) {
    throw new ValidationError(
      { rating: "ugc.rating_not_accepted" },
      { messageKey: "validation.failed" },
    );
  }
  if (typeof input.rating === "number") {
    assertRatingInRange(input.rating, config);
    rating = input.rating;
  }
  if (ctx.kind === "REVIEW") {
    if (rating === null && config.rating.enabled && config.rating.required) {
      throw new ValidationError(
        { rating: "ugc.rating_required" },
        { messageKey: "validation.failed" },
      );
    }
    if (actor.userId && (await userHasReviewOnEntry(entry.id, actor.userId))) {
      throw new ConflictError({ messageKey: "ugc.you_have_already_reviewed_this" });
    }
  }

  // Threading (comments only): resolve parent, enforce depth + reply rights.
  let parentId: string | null = null;
  let rootId: string | null = null;
  if (input.parentId) {
    if (ctx.kind !== "COMMENT")
      throw new BadRequestError({ messageKey: "ugc.only_comments_can_be_threaded" });
    const parent = await findUgcPostById(input.parentId);
    if (!parent || parent.entryId !== entry.id || parent.deletedAt) {
      throw new NotFoundError({ messageKey: "ugc.the_comment_you_re_replying_to" });
    }
    if (!actor.isAdmin && !config.allowUserReplies) {
      throw new ForbiddenError({ messageKey: "ugc.replies_are_disabled_here" });
    }
    // One predicate, shared with the renderer and the official-reply path
    // (#960) — see `thread-depth.ts` for why an agreeing second comparison is
    // not the same thing as one value.
    if (!acceptsReplyAt(await depthOf(parent.id), config.maxDepth)) {
      throw new BadRequestError({
        messageKey: "ugc.reply_too_deep",
        params: { maxDepth: config.maxDepth },
      });
    }
    parentId = parent.id;
    rootId = parent.rootId ?? parent.id;
  }

  // Attachment (when the matrix collects one).
  let attachmentAssetId: string | null = null;
  const attachmentField = plan.fields.find((f) => f.key === "attachment");
  if (input.attachmentAssetId) {
    if (!attachmentField)
      throw new BadRequestError({ messageKey: "ugc.attachments_aren_t_accepted_here" });
    attachmentAssetId = await resolveAttachment(input.attachmentAssetId, actor, entry.id);
  } else if (attachmentField?.requirement === "required") {
    throw new ValidationError(
      { attachment: "ugc.attachment_required" },
      { messageKey: "validation.failed" },
    );
  }

  const isPrivate = config.allowPrivate ? input.isPrivate === true : false;
  const { bodyHtml, bodyFormat } = ratingOnly
    ? { bodyHtml: "", bodyFormat: "plain" }
    : renderBody(bodySource, input.bodyFormat);

  // Spam screen (Settings-driven): a banned word, too many links, or a recent
  // duplicate quietly lands the post in SPAM — kept out of public, never
  // revealed to the author (no oracle). Otherwise the moderation config decides.
  // The entry's organisation's own banned words and link limit (F-221).
  const antiAbuse = await getUgcAntiAbuseConfig(organizationById(entry.organizationId));
  // A rating-only review goes to the moderation the type sets, as one with
  // text does: it moves the average all the same, so where reviews wait for
  // approval it waits too. Only the content checks have nothing to read on it,
  // and it is no duplicate of another customer's empty text: its repeat is the
  // same account's second review, which the one-review rule above refuses.
  const spam =
    screenBody(`${title ?? ""} ${bodySource}`, antiAbuse).spam ||
    (!ratingOnly &&
      (await hasRecentDuplicate({
        entryId: entry.id,
        bodySource,
        userId: actor.userId ?? null,
        ip: actor.ip ?? null,
        since: new Date(Date.now() - DUPLICATE_WINDOW_MS),
      })));
  const status = spam ? "SPAM" : initialPostStatus(config);

  const post = await createUgcPost({
    kind: ctx.kind,
    entryId: entry.id,
    // The entry's organisation. A public visitor has no acting one (#707).
    organizationId: entry.organizationId,
    userId: actor.userId ?? null,
    parentId,
    rootId,
    rating,
    title: title ?? null,
    bodySource,
    bodyHtml,
    bodyFormat,
    authorName: columns.authorName ?? null,
    authorEmail: columns.authorEmail ?? null,
    authorMobile: columns.authorMobile ?? null,
    authorTel: columns.authorTel ?? null,
    authorWebsite: columns.authorWebsite ?? null,
    authorCompany: columns.authorCompany ?? null,
    authorCountry: columns.authorCountry ?? null,
    attachmentAssetId,
    isPrivate,
    // The author decided it, so no moderator may lift it (F-074).
    authorPrivate: isPrivate,
    status,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
  }).catch((error: unknown) => {
    // Two reviews by one account at once: the database rule holds the second (F-376).
    if (isUniqueViolationOn(error, "ugc_posts_one_review_per_user")) {
      throw new ConflictError({ messageKey: "ugc.you_have_already_reviewed_this" });
    }
    throw error;
  });

  // The attachment's intent is spent (#910), after the post exists rather than
  // before: a post refused by a later rule would otherwise leave the poster
  // holding an asset they can no longer reference and cannot re-upload, since
  // identical bytes for the same intent dedupe back to the spent row.
  if (attachmentAssetId) {
    await markAssetIntentsUsed([attachmentAssetId]);
  }

  // The composed page counts posts: refresh it as moderation does (F-375).
  await bustContentPagesForEntry(entry.id);

  await recordAudit({
    actorId: actor.userId ?? undefined,
    action: AuditAction.UgcCreated,
    targetType: "ugc_post",
    targetId: post.id,
    metadata: { kind: ctx.kind, entryId: entry.id, status },
  });

  // Ops alert — neutral wording, no oracle to the author about moderation state.
  await notify(
    "ugc.submitted.ops",
    {
      kind: ctx.kind.toLowerCase(),
      entryTitle: entry.title,
      status: status.toLowerCase(),
      author: columns.authorEmail ?? actor.email ?? "guest",
    },
    { dedupeKey: `ugc-submitted-ops-${post.id}` },
  );

  return toOwnDTO(post, config);
}

/** List the caller's own posts across every status (paginated). */
export async function listOwnPosts(userId: string, query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = ownUgcListContract.resolve(query, dateContext);
  // One call, so the total cannot describe a different set from the page (#900).
  const { rows, total } = await listUgcPostsForUser(userId, page.skip, page.take, {
    filter: where,
    orderBy,
  });
  return {
    items: rows.map((row) => toOwnDTO(row, moderationOf(row.entry.contentType.config))),
    ...pageMeta(total, page),
  };
}

/** Resolve the UGC config governing a post (via its entry's content type). */
async function configForPost(entryId: string): Promise<UgcTypeConfig> {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER });
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  const type = await findContentTypeById(entry.contentTypeId);
  return assertUgcEnabled(type?.config ?? null);
}

/**
 * Edit an own post: allowed only while PENDING and within `editWindowMinutes` of
 * creation; the body is re-rendered/sanitized and stays PENDING. A foreign post
 * reads as 404; a closed window or non-pending post → 409.
 */
export async function editOwnPost(
  userId: string,
  id: string,
  input: { bodySource: string; bodyFormat?: string; title?: string },
) {
  const post = await findUgcPostForUser(id, userId);
  if (!post) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  /*
   * 🔒 #901 — derived from what the author was TOLD, not from what is stored.
   *
   * A post caught as SPAM is reported to its author as PENDING so a spammer
   * gets no signal, and this refusal used to defeat that mask from one step
   * away: the author is shown PENDING, edits, and is told the post "can no
   * longer be edited" — which happens only to a post that is NOT pending. The
   * mask and the refusal now read the same value, so the two are one answer.
   *
   * The config is loaded FIRST, which it was not before, and that ordering is
   * the whole correctness of this. Masking SPAM to a hard-coded PENDING would
   * close the oracle under `manual` and open its mirror image under `auto`,
   * where a clean post is APPROVED and therefore not editable: the spam post
   * would have become the only one its author could edit. Asking what a clean
   * post in THIS configuration would have been makes both settings answer the
   * same way, and the config is already on hand for the window check.
   *
   * It does not launder the post past moderation. `updateUgcPostBody` only ever
   * writes `SPAM` to `status` (F-440), so a SPAM post its author edits is still
   * SPAM, still out of every public read, and still SPAM in the moderator's queue.
   *
   * AC5, said rather than assumed: this closes the CONTENT oracle. A spam post
   * reaches the same answer by a different path and may take a different amount
   * of time to do it; timing is a separate question and this does not claim to
   * have closed it.
   */
  const config = await configForPost(post.entryId);
  if (maskStatusForAuthor(post.status, config) !== "PENDING")
    throw new ConflictError({ messageKey: "ugc.this_post_can_no_longer_be" });

  const windowMs = config.editWindowMinutes * 60 * 1000;
  if (windowMs <= 0 || Date.now() - post.createdAt.getTime() > windowMs) {
    throw new ConflictError({ messageKey: "ugc.the_edit_window_for_this_post" });
  }

  const bodySource = (input.bodySource ?? "").trim();
  if (!bodySource)
    throw new ValidationError({ text: "validation.required" }, { messageKey: "validation.failed" });
  const { bodyHtml, bodyFormat } = renderBody(bodySource, input.bodyFormat);

  // The edit is screened like a new post (F-440): a clean first text can become
  // links within the window, in a post that already passed the screen. A hit is
  // SPAM, out of every public read and, as at creation, not told to the author.
  // The duplicate check is not repeated: the post would be its own duplicate.
  const title = input.title !== undefined ? input.title.trim() || null : (post.title ?? null);
  const antiAbuse = await getUgcAntiAbuseConfig(organizationById(post.organizationId));
  const spam = screenBody(`${title ?? ""} ${bodySource}`, antiAbuse).spam;

  // The write repeats the state the edit was decided on (F-441): a post decided
  // in between is a 409, not an edit that lands on it.
  const updated = await updateUgcPostBody(
    id,
    {
      bodySource,
      bodyHtml,
      bodyFormat,
      ...(input.title !== undefined ? { title } : {}),
      ...(spam ? { status: "SPAM" as const } : {}),
    },
    {
      status: post.status,
      windowStart: new Date(Date.now() - windowMs),
      organizationId: post.organizationId,
    },
  );
  if (!updated) throw new ConflictError({ messageKey: "ugc.this_post_can_no_longer_be" });
  await recordAudit({
    actorId: userId,
    action: AuditAction.UgcEdited,
    targetType: "ugc_post",
    targetId: id,
  });
  return toOwnDTO(updated, config);
}

/** Soft-delete an own post (any status); a foreign id reads as 404. */
export async function deleteOwnPost(userId: string, id: string): Promise<void> {
  const post = await findUgcPostForUser(id, userId);
  if (!post) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  await softDeleteUgcPost(id);
  await bustContentPagesForEntry(post.entryId);
  await recordAudit({
    actorId: userId,
    action: AuditAction.UgcDeleted,
    targetType: "ugc_post",
    targetId: id,
  });
}

/** Build an actor from an authenticated user id (loads account identity for prefill). */
export async function actorFromUser(
  userId: string | undefined,
  meta: { ip?: string | null; userAgent?: string | null },
): Promise<UgcActor> {
  if (!userId) return { ip: meta.ip, userAgent: meta.userAgent };
  const user = await findUserById(userId);
  if (!user) return { ip: meta.ip, userAgent: meta.userAgent };
  return {
    userId: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone,
    isAdmin: user.role === "ADMIN",
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
}
