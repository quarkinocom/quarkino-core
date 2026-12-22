import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { DataExportStatus } from "../../generated/prisma/enums.js";
import { resolvePage, pageMeta } from "../../utils/pagination.js";
import type { PageRequest } from "../../utils/pagination.js";
import { BadRequestError } from "../../utils/app-error.js";
import { parseBoundary } from "../../utils/list-query.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { isExpired } from "../authz/grant-expiry.js";
import { maskRecipient } from "../../utils/mask-address.js";

/**
 * The privacy requests an operator can see (#1470 D10).
 *
 * Two tables answer it and neither is organisation-scoped: a person's request
 * for a copy of their data answers what the INSTANCE holds about them across
 * every organisation, and a postponed erasure is the instance's legal record.
 * So the list is the instance's, and an operator acting in another organisation
 * is refused before any row is read (the rule `GET .../notifications/deliveries`
 * keeps for the same reason).
 *
 * An erasure that was carried out at once leaves no request behind: the account
 * is scrubbed and the audit log says so. What is listed here is the erasure that
 * COULD NOT be (a fiscal document the law says to keep), with the date it can.
 */

export interface ListPrivacyRequestsQuery extends PageRequest {
  kind?: "export" | "erasure";
  status?: DataExportStatus | "DISCHARGED";
  userId?: string;
  dueBefore?: string;
}

/** How far into the merged list a page may be: both tables are read up to it. */
const READ_TO_MAX = 10_000;

const EXPORT_STATUSES: readonly string[] = ["PENDING", "BUILDING", "READY", "FAILED", "EXPIRED"];

interface Row {
  id: string;
  kind: "export" | "erasure";
  userId: string | null;
  subject: string | null;
  status: string;
  requestedAt: Date;
  dueAt: Date | null;
  completedAt: Date | null;
  overdue: boolean;
  documentNumber: string | null;
}

/**
 * The status of an export as the clock has it (F-289): READY until its window
 * closes and EXPIRED from then on, as the person's own read says. The stored
 * status only catches up when the sweep runs.
 */
function exportStatusByTheClock(status: string, expiresAt: Date | null, now: Date): string {
  return status === "READY" && isExpired(expiresAt, now) ? "EXPIRED" : status;
}

/** The same rule as a filter, so a list by status and the status a row shows agree. */
function exportStatusWhere(
  status: DataExportStatus,
  now: Date,
): Prisma.DataExportRequestWhereInput {
  if (status === "EXPIRED") {
    return { OR: [{ status: "EXPIRED" }, { status: "READY", expiresAt: { lte: now } }] };
  }
  if (status === "READY") {
    return { status: "READY", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  }
  return { status };
}

const byNewest = (a: Row, b: Row) =>
  b.requestedAt.getTime() - a.requestedAt.getTime() || (a.id < b.id ? 1 : -1);

export async function listPrivacyRequests(query: ListPrivacyRequestsQuery, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, "privacy.requests_instance_only");
  const page = resolvePage(query);
  const now = new Date();
  const due = parseBoundary(query.dueBefore, "dueBefore");
  const wantExport =
    query.kind !== "erasure" &&
    (query.status === undefined || EXPORT_STATUSES.includes(query.status));
  const wantErasure =
    query.kind !== "export" &&
    (query.status === undefined || query.status === "PENDING" || query.status === "DISCHARGED");

  const exportWhere: Prisma.DataExportRequestWhereInput = {
    ...(query.status ? exportStatusWhere(query.status as DataExportStatus, now) : {}),
    ...(query.userId ? { userId: query.userId } : {}),
    ...(due ? { expiresAt: { lt: due } } : {}),
  };
  const erasureWhere: Prisma.PendingErasureWhereInput = {
    ...(query.status === "DISCHARGED" ? { dischargedAt: { not: null } } : {}),
    ...(query.status === "PENDING" ? { dischargedAt: null } : {}),
    ...(query.userId ? { userId: query.userId } : {}),
    ...(due ? { executableAt: { lt: due } } : {}),
  };
  // Each source is read to the end of the requested page and the two are merged:
  // the page is a slice of a union, and a slice of each would not be one.
  const upTo = page.skip + page.take;
  if (upTo > READ_TO_MAX) throw new BadRequestError({ messageKey: "list.page_too_far" });
  const [exports, exportTotal, erasures, erasureTotal] = await Promise.all([
    wantExport
      ? prisma.dataExportRequest.findMany({
          where: exportWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: upTo,
        })
      : [],
    wantExport ? prisma.dataExportRequest.count({ where: exportWhere }) : 0,
    wantErasure
      ? prisma.pendingErasure.findMany({
          where: erasureWhere,
          orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
          take: upTo,
        })
      : [],
    wantErasure ? prisma.pendingErasure.count({ where: erasureWhere }) : 0,
  ]);

  const rows: Row[] = [
    ...exports.map((row): Row => ({
      id: row.id,
      kind: "export",
      userId: row.userId,
      subject: null,
      status: exportStatusByTheClock(row.status, row.expiresAt, now),
      requestedAt: row.createdAt,
      dueAt: row.expiresAt,
      completedAt: row.completedAt,
      overdue: false,
      documentNumber: null,
    })),
    ...erasures.map((row): Row => ({
      id: row.id,
      kind: "erasure",
      userId: row.userId,
      subject: maskRecipient(row.subjectEmail),
      status: row.dischargedAt ? "DISCHARGED" : "PENDING",
      requestedAt: row.requestedAt,
      dueAt: row.executableAt,
      completedAt: row.dischargedAt,
      overdue: row.dischargedAt === null && row.executableAt.getTime() <= now.getTime(),
      documentNumber: row.documentNumber,
    })),
  ]
    .sort(byNewest)
    .slice(page.skip, upTo);

  return {
    requests: rows.map((row) => ({
      ...row,
      requestedAt: row.requestedAt.toISOString(),
      dueAt: row.dueAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
    ...pageMeta(exportTotal + erasureTotal, page),
  };
}
