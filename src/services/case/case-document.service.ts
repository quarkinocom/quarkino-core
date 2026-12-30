import { contactAddressOf } from "../notifications/contact-address.js";
import { createHash, randomBytes } from "node:crypto";
import { isServableToAuthorised } from "../media/scan/resolution.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { deleteMedia } from "../media/media.service.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import {
  appendCaseEvent,
  findCaseById,
  findCaseForUser,
  findCaseInOrganization,
} from "../../repositories/case/case.repository.js";
import type { OrgReach } from "../authz/org-reach.js";
import {
  createCaseDocument,
  deletePendingDocument,
  findCaseDocumentById,
  listCaseDocuments,
  reviewCaseDocument as reviewCaseDocumentRow,
} from "../../repositories/case/case-document.repository.js";
import {
  consumeCaseDownloadToken,
  createCaseDownloadToken,
  findCaseDownloadTokenByHash,
} from "../../repositories/case/case-download-token.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { acceptUpload } from "../media/media.service.js";
import { POLICY_KEY } from "../media/policy-defaults.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { notify } from "../notifications/notify.js";
import { resolveCaseConfig } from "./case-config.service.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../utils/app-error.js";

/** How long a minted download token is valid (short-lived by design). */
const TOKEN_TTL_MS = 2 * 60 * 1000;

/**
 * Who is asking for a document: its owner, or an operator.
 *
 * An operator reaches the documents of the cases IN THEIR ORGANISATION, and a
 * union makes the reach impossible to leave out. This was `isCaseAdmin?:
 * boolean`, documented as "may access any case's documents" — and it meant
 * exactly that: an operator in one organisation minted a token for, downloaded
 * and rejected another organisation's customer's passport (#1114), while the
 * case itself answered them 404. #1062 had moved the three CASE routes onto
 * `findCaseInOrganization`; the three document routes went through here, and
 * nothing here asked.
 */
export type DocActor =
  { id: string; isCaseAdmin?: false } | { id: string; isCaseAdmin: true; reach: OrgReach };

function toDocDTO(doc: {
  id: string;
  type: string;
  status: string;
  reviewerNote: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: doc.id,
    type: doc.type,
    status: doc.status,
    reviewerNote: doc.reviewerNote,
    reviewedAt: doc.reviewedAt?.toISOString() ?? null,
    createdAt: doc.createdAt.toISOString(),
  };
}

/** Upload a document to an own case: gated by the MIME allow-list, size, magic bytes. Stored RAW. */
export async function uploadCaseDocument(
  actor: DocActor,
  caseId: string,
  input: { type: string; filename: string; mimeType: string; body: Buffer },
) {
  const kase = await findCaseForUser(caseId, actor.id);
  if (!kase) throw new NotFoundError({ messageKey: "case.case_not_found" });

  // The fourth upload path, and the one the breakdown did not count (M36
  // T36.1c). It had the strictest checks of the four — it was where the
  // magic-byte sniff was invented — and it now answers to the same policy as
  // the other three, which is what makes "the same file is accepted or refused
  // identically" assertable rather than hopeful.
  const asset = await acceptUpload({
    // The case's organisation. A customer uploading their own document carries
    // no acting organisation, and the document belongs where the case does
    // (#755).
    organizationId: kase.organizationId,
    body: input.body,
    contentType: input.mimeType,
    originalName: input.filename,
    createdById: actor.id,
    // A case document is private (D7); the `ugc_attachment` policy is the
    // seeded private-document rule, and it carries exactly the limits this
    // path enforced before.
    policyKey: POLICY_KEY.UgcAttachment,
  });
  const doc = await createCaseDocument({
    userId: actor.id,
    caseId,
    type: input.type,
    assetId: asset.id,
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CaseDocumentUploaded,
    targetType: "case_document",
    targetId: doc.id,
    metadata: { caseId, type: input.type },
  });
  return toDocDTO(doc);
}

/** An own case's documents + the required-doc checklist (status per type). */
export async function listCaseDocumentsForUser(actor: DocActor, caseId: string) {
  const kase = await findCaseForUser(caseId, actor.id);
  if (!kase) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const docs = await listCaseDocuments(caseId);
  const type = await findContentTypeById(kase.contentTypeId);
  const config = resolveCaseConfig(type?.config ?? null);

  const byType = new Map<string, string>();
  for (const d of docs) {
    // "best" status per type: approved > pending > rejected
    const rank = (s: string) => (s === "approved" ? 3 : s === "pending" ? 2 : 1);
    if (!byType.has(d.type) || rank(d.status) > rank(byType.get(d.type)!))
      byType.set(d.type, d.status);
  }
  const checklist = (config?.requiredDocTypes ?? []).map((t) => ({
    key: t.key,
    label: t.label,
    required: t.required ?? false,
    status: byType.get(t.key) ?? "missing",
  }));

  return { documents: docs.map(toDocDTO), checklist };
}

/** Delete an own, still-pending document (and its stored asset). */
export async function deleteCaseDocumentForUser(actor: DocActor, caseId: string, docId: string) {
  const doc = await findCaseDocumentById(docId);
  if (!doc || doc.caseId !== caseId || doc.userId !== actor.id) {
    throw new NotFoundError({ messageKey: "case.document_not_found" });
  }
  const removed = await deletePendingDocument(docId, actor.id);
  if (removed.count === 0)
    throw new ForbiddenError({ messageKey: "case.only_a_pending_document_can_be" });
  /*
   * 🔴 The BYTES, not only the row (#893).
   *
   * This used to be `deleteAsset(doc.assetId)` — `prisma.asset.delete`, which
   * removes the row and leaves the object where it is. The file is a passport
   * scan or a birth certificate, and the person deleting it has every reason to
   * believe it is gone. It was not: the row went, the identity document stayed,
   * and nothing afterwards knew where it was, because the `storageKey` lived on
   * the row that had just been deleted.
   *
   * `deleteMedia` rather than a `storage.delete` here, and the reason is the
   * one written in its own body: the bucket is resolved from the ASSET's target
   * rather than from the policy's, because a policy repointed after the upload
   * would send this delete to a bucket that never held the object — it would
   * find nothing, succeed, and leave the bytes behind for ever. It also checks
   * whether another asset shares these bytes before removing them.
   *
   * The `CaseDocument` row is deleted first, so the usage count this path
   * reaches is zero and the ordinary refusal does not fire. That order is
   * deliberate in both places: a row pointing at nothing is a broken asset
   * every reader trips over, while an object with no row costs money alone.
   */
  /*
   * 🔴 …and `deleteMedia` can REFUSE, which this route must never pass on.
   *
   * It throws `ConflictError` when something else still references the asset,
   * and that refusal is right for the media library — an operator deleting an
   * image another page renders should be stopped. It is wrong here, in both
   * directions at once. The `CaseDocument` row is already gone by this line, so
   * a 409 would leave the document deleted, the bytes kept, and the customer
   * told "this media is in use" about their own passport scan, with nothing
   * they could do about it. And it would be a status the route does not
   * declare — the thrown-status registry is what found this, after #893
   * swapped `deleteAsset` for `deleteMedia` and brought the whole of its
   * refusal surface along with the repair.
   *
   * Reaching it means another record genuinely needs these bytes, so KEEPING
   * them is the correct outcome and the delete has done everything it should.
   * What must not happen is that being invisible: #893 exists because a
   * deletion that quietly kept an identity document looked like success. The
   * audit entry carries the reason, so "the bytes are still there" is a fact
   * somebody can find rather than one they have to discover.
   */
  // `owner`: the customer took their own file back, so the media layer's
  // entry does not name it ("passport-front.jpg" is the document they meant
  // to remove).
  let assetRetained = false;
  try {
    await deleteMedia(doc.assetId, undefined, { cause: "owner" });
  } catch (error) {
    if (!(error instanceof ConflictError)) throw error;
    assetRetained = true;
  }
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CaseDocumentDeleted,
    targetType: "case_document",
    targetId: docId,
    ...(assetRetained
      ? { metadata: { assetRetained: true, reason: "another record still references the file" } }
      : {}),
  });
}

/**
 * Load a document the actor may access (owner or a `cases:manage` admin), else
 * 404 — and, when the caller came in through a URL that NAMES a case, only if
 * the document is in that case (#946).
 *
 * 🔴 `caseId` is required rather than optional. Every admin route on this
 * surface is `/admin/cases/{id}/documents/{docId}/…`, and the reason the id was
 * dropped is that nothing made anybody pass it: three handlers read
 * `request.params.docId` and left `request.params.id` unused, so a document was
 * reviewed and downloaded through ANY case's URL and answered 200. An optional
 * parameter would have left the next handler free to make the same omission.
 * `null` is how a caller says "no case in the path", and it has to be typed out.
 *
 * `deleteCaseDocumentForUser` above has always checked this — the customer path
 * got it right and the operator path did not, which is the more usual direction
 * than it sounds: the customer path's check falls out of scoping by owner, and
 * the operator path had no owner to scope by.
 *
 * It is not a privilege escalation and never was: an admin holding
 * `cases.process` may already reach every case document through its CORRECT
 * URL. What the path asserted was a lie a client could not detect — and on the
 * day per-case assignment becomes a rule, it would be written on `params.id`,
 * which these handlers ignore.
 */
async function accessibleDocument(actor: DocActor, docId: string, caseId: string | null) {
  const doc = await findCaseDocumentById(docId);
  if (!doc) throw new NotFoundError({ messageKey: "case.document_not_found" });
  if (actor.isCaseAdmin) {
    // The document's organisation is its case's (`CaseDocument: scoped("Case")`),
    // so the case is what gets checked — and a document with no case has no
    // organisation to check, so an operator does not reach it. Every admin route
    // names a case, so none is refused by that.
    const inReach = doc.caseId ? await findCaseInOrganization(doc.caseId, actor.reach) : null;
    if (!inReach) throw new NotFoundError({ messageKey: "case.document_not_found" });
  } else if (doc.userId !== actor.id) {
    throw new NotFoundError({ messageKey: "case.document_not_found" });
  }
  // The same answer, and the same envelope, an unknown document id already
  // gives: a caller must not be able to tell "that document is somewhere else"
  // from "there is no such document".
  if (caseId !== null && doc.caseId !== caseId)
    throw new NotFoundError({ messageKey: "case.document_not_found" });
  return doc;
}

/** Mint a short-lived, single-use, IP-bound download token for a document. */
export async function mintDownloadToken(
  actor: DocActor,
  docId: string,
  ip: string | null,
  caseId: string | null,
) {
  const doc = await accessibleDocument(actor, docId, caseId);
  const rawToken = randomBytes(32).toString("base64url");
  await createCaseDownloadToken({
    documentId: doc.id,
    tokenHash: createHash("sha256").update(rawToken).digest("hex"),
    mintedById: actor.id,
    requestIp: ip,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CaseDocumentTokenMinted,
    targetType: "case_document",
    targetId: doc.id,
  });
  return { token: rawToken, expiresInSeconds: Math.floor(TOKEN_TTL_MS / 1000) };
}

/**
 * Redeem a download token → the asset to stream.
 *
 * Single-use, expiry-checked, IP-bound — and, since #894, **bound to the
 * caller**. It was not: the four checks were the token, its use, its expiry and
 * the minting ADDRESS, so a second signed-in account on the same address that
 * held the token downloaded the document. "Same address" is a household, an
 * office, a school, a mobile carrier's CGNAT; and the raw token travels in a
 * query string, so it reaches server access logs, proxy logs and the browser's
 * own history — places a second person on that network plausibly reaches.
 *
 * 🔴 **Two checks, not one, and they answer different questions.**
 *
 *   - `mintedById` — is this the person the token was issued to? Makes a leaked
 *     token useless to anybody else, including another administrator.
 *   - `accessibleDocument` — may they *still* see this document? Re-evaluated at
 *     redemption, so an operator whose case access was revoked in the two
 *     minutes the token lives cannot spend it. The minter check alone would
 *     pass that; the access check alone would let any other `cases:manage`
 *     holder spend a token found in a log.
 *
 * Both refusals are the **404** every other document-not-yours answer on this
 * surface gives, so a token cannot become an oracle for which document ids
 * exist. Reuse → 410; expired or foreign-IP → 403.
 */
export async function redeemDownloadToken(
  token: string,
  ip: string | null,
  /** The case the URL names, or null where the route has none (#946). */
  caseId: string | null = null,
  /** The signed-in caller. Every route on this surface requires one. */
  actor: DocActor,
) {
  const grant = await findCaseDownloadTokenByHash(createHash("sha256").update(token).digest("hex"));
  if (!grant) throw new ForbiddenError({ messageKey: "case.download_token_invalid" });
  if (grant.usedAt) throw new GoneError({ messageKey: "case.download_link_used" });
  if (grant.expiresAt.getTime() < Date.now())
    throw new ForbiddenError({ messageKey: "case.download_link_expired" });
  if (grant.requestIp && grant.requestIp !== ip) {
    throw new ForbiddenError({ messageKey: "case.download_link_network_bound" });
  }

  // #894 — the token is the caller's, or it is nobody's. `null` is a row minted
  // before the column existed and is refused rather than waved through: for a
  // two-minute single-use token, failing closed costs one re-mint.
  if (grant.mintedById !== actor.id) {
    throw new NotFoundError({ messageKey: "case.document_not_found" });
  }

  // #946 — read the document and check the case BEFORE the token is spent. A
  // single-use token burnt by a mistyped case id would cost an operator a
  // second round trip for a mistake the server could see coming, and the token
  // is the expensive half of this flow.
  //
  // #894 — through `accessibleDocument`, the SAME check the mint runs, so the
  // caller's access is re-evaluated at redemption rather than assumed from two
  // minutes ago. It throws the same 404 for a document that is not theirs.
  const doc = await accessibleDocument(actor, grant.documentId, caseId);

  const asset = await findAssetById(doc.assetId);
  if (!asset) throw new NotFoundError({ messageKey: "case.document_not_found" });
  // F-562: the scan verdict is read BEFORE the token is spent and before the
  // audit row says the bytes were taken. The token says this person may see the
  // file; it says nothing about the bytes, and an infected one is not made safe
  // by its audience (M60 T60.6). Refused here, nothing is spent or recorded, and
  // the audit log never claims a download that did not happen.
  if (!isServableToAuthorised(asset)) {
    throw new NotFoundError({ messageKey: "media.media_not_found" });
  }

  const consumed = await consumeCaseDownloadToken(grant.id, ip, actor.id);
  if (!consumed) throw new GoneError({ messageKey: "case.download_link_used" });
  await recordAudit(
    {
      // #894 — the row could not name who took the bytes. An identity document
      // downloaded by nobody in particular is an audit trail that cannot answer
      // the one question it exists for.
      actorId: actor.id,
      action: AuditAction.CaseDocumentDownloaded,
      targetType: "case_document",
      targetId: doc.id,
    },
    undefined,
    // And an operator does not take it at all where that cannot be written: the
    // link is spent, and the next one opens it. A person's own paper is theirs.
    actor.isCaseAdmin
      ? () => new ServiceUnavailableError({ messageKey: "case.document_not_recorded" })
      : undefined,
  );
  return { asset };
}

/** Admin review of a document (M22 T22.4 service; wired in T22.6): approve/reject + note. */
/** Every refusal of a document review, without the write (F-296). */
export async function checkReviewCaseDocument(
  admin: { id: string; reach: OrgReach },
  docId: string,
  status: string,
  caseId: string | null,
) {
  // Through the shared loader rather than its own lookup (#946). A second
  // `findCaseDocumentById` here is how this handler came to have a different
  // answer from the other two about which documents exist.
  const doc = await accessibleDocument(
    { id: admin.id, isCaseAdmin: true, reach: admin.reach },
    docId,
    caseId,
  );
  if (status !== "approved" && status !== "rejected") {
    throw new BadRequestError({ messageKey: "case.review_status_must_be_approved_or" });
  }
  return doc;
}

export async function reviewCaseDocument(
  admin: { id: string; reach: OrgReach },
  docId: string,
  input: { status: "approved" | "rejected"; note?: string },
  caseId: string | null,
) {
  // Through the shared loader rather than its own lookup (#946). A second
  // `findCaseDocumentById` here is how this handler came to have a different
  // answer from the other two about which documents exist.
  const doc = await checkReviewCaseDocument(admin, docId, input.status, caseId);
  const updated = await reviewCaseDocumentRow(docId, {
    status: input.status,
    reviewerNote: input.note ?? null,
    reviewedById: admin.id,
  });
  if (doc.caseId) {
    await appendCaseEvent({
      caseId: doc.caseId,
      type: "document_reviewed",
      note: input.note ?? null,
      actorId: admin.id,
      metadata: { documentId: docId, documentType: doc.type, status: input.status },
    });
  }
  const owner = await findUserById(doc.userId);
  if (owner) {
    await notify(
      "case.document_reviewed",
      { documentType: doc.type, status: input.status, note: input.note ?? "", documentId: docId },
      { user: contactAddressOf(owner), dedupeKey: `case-doc-reviewed-${docId}-${input.status}` },
    );
  }
  return toDocDTO(updated);
}

/** The case a document belongs to (for admin authorization scoping in T22.6). */
export async function caseOfDocument(docId: string) {
  const doc = await findCaseDocumentById(docId);
  if (!doc?.caseId) return null;
  return findCaseById(doc.caseId);
}
