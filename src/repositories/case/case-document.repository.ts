import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";

/** Persistence for privately-owned case documents (M22 T22.4). */

export function createCaseDocument(input: {
  userId: string;
  caseId: string | null;
  type: string;
  assetId: string;
}) {
  return prisma.caseDocument.create({ data: input });
}

export function findCaseDocumentById(id: string) {
  return prisma.caseDocument.findUnique({ where: { id } });
}

export function listCaseDocuments(caseId: string) {
  return prisma.caseDocument.findMany({ where: { caseId }, orderBy: { createdAt: "desc" } });
}

export function listUserDocuments(userId: string) {
  return prisma.caseDocument.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
}

/** Delete only an own, still-pending document (idempotent updateMany-style guard). */
export function deletePendingDocument(id: string, userId: string) {
  return prisma.caseDocument.deleteMany({ where: { id, userId, status: "pending" } });
}

export function reviewCaseDocument(
  id: string,
  input: { status: string; reviewerNote?: string | null; reviewedById: string },
) {
  return prisma.caseDocument.update({
    where: { id },
    data: {
      status: input.status,
      reviewerNote: input.reviewerNote ?? null,
      reviewedById: input.reviewedById,
      reviewedAt: new Date(),
    },
  });
}

/**
 * Count documents awaiting review — the nav/dashboard badge (#806).
 *
 * 🔴 This took no organisation and counted every one of them. `CaseDocument` is
 * `scoped("Case")`, so the narrowing goes through the case the way every other
 * read of this model does. Measured before the fix: three pending documents
 * across two organisations returned 3 to a caller who could read one of them,
 * while the `cases.open` badge one item over returned 1 against the same
 * fixture.
 *
 * It leaks volume rather than content — a number, refreshed at most every 30
 * seconds — and it also makes the badge useless as a work queue, because the
 * operator clicks through to a list showing fewer rows than the badge promised.
 */
export function countPendingDocuments(organizationId: string): Promise<number> {
  return prisma.caseDocument.count({
    where: { status: "pending", case: { ...whereForOrg("own_org", organizationId) } },
  });
}
