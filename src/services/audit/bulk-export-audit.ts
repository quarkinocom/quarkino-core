import { ServiceUnavailableError } from "../../utils/app-error.js";
import type { FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "./audit.service.js";

/**
 * The record a synchronous export leaves behind (#814).
 *
 * 🔴 Two endpoints returned a file of personal data on a single GET and left
 * nothing at all. `GET /admin/users/export` returns every account's id, email,
 * name, role, status, address count and join date; `GET
 * /admin/newsletter/subscribers/export` returns every subscriber's address and
 * their consent decision. Both predate the M42 transfer system, which records
 * `transfer.requested` and `transfer.personal_disclosure` for every job — so
 * the panel's newest exports were audited and its oldest, largest two were not.
 *
 * The asymmetry inside one controller was the sharpest part: every write on
 * `admin-user.controller.ts` recorded a row, and so did the READ of somebody's
 * live sessions, on the principle that knowing where a person is signed in
 * should leave a trace. Taking every person's contact details as a file did not.
 *
 * ## Why not route these through `requestExport`
 *
 * It would be the tidier answer and it is a different change: these URLs answer
 * synchronously with the file, and the transfer system answers 202 with a job
 * to poll. `GET /admin/forms/{id}/submissions/export` shows the seam — it runs
 * a real export job inline and falls back to 202 when the job does not settle
 * in time, which is a contract its callers had to be written for. Making the
 * two legacy URLs do that is a migration, not an audit fix, and the audit
 * should not wait for it.
 *
 * ## What goes in, and what deliberately does not
 *
 * Ids, counts and the FILTER — never a value out of the rows. An audit log that
 * carried a slice of the export would be a second copy of the thing it audits,
 * readable by everyone who may read the log. The filter is the exception and
 * belongs here: "took the whole customer list" and "took the two accounts
 * matching a search" are different acts, and without it the entry cannot tell
 * them apart.
 */
export function recordBulkExport(
  request: FastifyRequest,
  exportName: "users" | "newsletter_subscribers",
  rowCount: number,
  filters: Record<string, string | null>,
): Promise<void> {
  return recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.BulkExportTaken,
      targetType: AuditTargetType.BulkExport,
      // The export's name, not a record's id: a file of every customer has no
      // single subject. `history.searched` addresses itself the same way.
      targetId: exportName,
      metadata: {
        rowCount,
        // Only the filters that were actually supplied, so an unfiltered export
        // — the dangerous one — reads as `{}` rather than as a row of nulls
        // that has to be squinted at.
        filters: Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== null)),
        includesPersonal: true,
      },
    },
    request.log,
    // Every row of these files is a person: no record, no file.
    () => new ServiceUnavailableError({ messageKey: "transfer.download_not_recorded" }),
  );
}
