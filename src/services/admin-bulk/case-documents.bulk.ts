import { checkReviewCaseDocument, reviewCaseDocument } from "../case/case-document.service.js";
import { defineBulkAction, NOTE_PARAM } from "./define.js";
import type { BulkActionContext, BulkActionDefinition } from "./types.js";

/**
 * Case-document bulk actions — approve / reject a batch of pending documents.
 * Each delegates to the same single-record `reviewCaseDocument` (timeline event
 * + owner notification), so the review rules never diverge between the single
 * and bulk paths.
 */
/**
 * The reviewer, and the organisation their selection is held to (#1114).
 *
 * `own_org` in the acting organisation, as the other bulk actions narrow. A
 * bulk selection is ids the CALLER supplies, so without it a document from
 * another organisation's case could be submitted directly and reviewed — the
 * single-document route's defect with a loop on the end.
 */
function reviewerOf(ctx: BulkActionContext) {
  return {
    id: ctx.actorId,
    reach: { organizationId: ctx.organizationId, orgScope: "own_org" as const },
  };
}

export const caseDocumentsBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "case_documents",
    action: "approve",
    label: "Approve documents",
    capability: "cases:manage",
    feature: "cases",
    params: [NOTE_PARAM],
    check: async (id, _params, ctx) => {
      await checkReviewCaseDocument(reviewerOf(ctx), id, "approved", null);
    },
    run: async (id, params, ctx) => {
      await reviewCaseDocument(
        reviewerOf(ctx),
        id,
        { status: "approved", ...(typeof params.note === "string" ? { note: params.note } : {}) },
        // A bulk action names DOCUMENTS, not a case — there is no case in the
        // path to hold it to, and inventing one would refuse every selection
        // that spanned two cases, which is what a bulk selection usually is.
        null,
      );
    },
  }),
  defineBulkAction({
    resource: "case_documents",
    action: "reject",
    label: "Reject documents",
    capability: "cases:manage",
    feature: "cases",
    params: [NOTE_PARAM],
    check: async (id, _params, ctx) => {
      await checkReviewCaseDocument(reviewerOf(ctx), id, "rejected", null);
    },
    run: async (id, params, ctx) => {
      await reviewCaseDocument(
        reviewerOf(ctx),
        id,
        { status: "rejected", ...(typeof params.note === "string" ? { note: params.note } : {}) },
        null,
      );
    },
  }),
];
