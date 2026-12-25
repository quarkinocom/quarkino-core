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

/**
 * One page of the documents waiting for review (F-246), oldest first: it is a
 * work queue. Narrowed through the case exactly as the badge above counts them,
 * so the list shows what the badge promised.
 */
export async function listPendingDocumentsPage(
  organizationId: string,
  page: { skip: number; take: number },
  ids?: readonly string[],
  status: "pending" | "approved" | "rejected" | "any" = "pending",
) {
  // The queue is worked from the oldest; every other view reads newest first (#129).
  const direction = status === "pending" ? ("asc" as const) : ("desc" as const);
  const where = {
    ...(status === "any" ? {} : { status }),
    case: { ...whereForOrg("own_org", organizationId) },
    ...(ids ? { id: { in: [...ids] } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.caseDocument.findMany({
      where,
      orderBy: [{ createdAt: direction }, { id: direction }],
      skip: page.skip,
      take: page.take,
      select: {
        id: true,
        caseId: true,
        type: true,
        status: true,
        createdAt: true,
        case: { select: { trackingCode: true, user: { select: { id: true, email: true } } } },
      },
    }),
    prisma.caseDocument.count({ where }),
  ]);
  return { rows, total };
}
