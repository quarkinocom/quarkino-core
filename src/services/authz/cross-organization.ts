import type { FastifyBaseLogger } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { OrgScope } from "./scope.js";

/**
 * Recording a read that crossed organisation boundaries (M33 T33.5b AC3).
 *
 * Every other audit entry in this system records a WRITE. This one records a
 * read, and the asymmetry is the point: a cross-organisation read is the single
 * power on this surface that leaves no other trace. The rows are unchanged and
 * the response looks like any other list, so without an entry here there is no
 * way to answer "who looked at another tenant's data, and under what grant".
 *
 * ## Only when it is actually exercised
 *
 * A holder of `:all_orgs` who happens to be acting at root reads exactly what
 * they would have read anyway — root IS the instance — so recording that would
 * fill the log with entries that describe nothing. The entry is written when
 * the grant CHANGED the answer: the caller holds `all_orgs` and was acting
 * somewhere that would otherwise have narrowed the query.
 *
 * ## It never fails the request
 *
 * `recordAudit` already swallows and logs its own errors. A read that succeeded
 * must not 500 because the log write did — the caller would retry, and the
 * retry would read the same rows while still not being recorded.
 */
export interface CrossOrganizationRead {
  actorId: string;
  /** The permission whose `:all_orgs` form was exercised. */
  permission: string;
  /** The organisation the request was acting as when it reached wider. */
  actingOrganizationId: string;
  /** Which model was read, so the entry says WHAT was seen, not only that something was. */
  model: string;
  /**
   * The one record read, when the read was of one (#182 C5a): the entry then
   * names it, and the organisation it belongs to, instead of the acting one.
   */
  target?: { type: string; id: string; organizationId: string };
  /** Which read of the model this was (`list`, `counts`, `conversation`, …). */
  read?: string;
}

/** True when the grant actually widened this query beyond the acting context. */
export function widenedBeyondActingOrganization(
  orgScope: OrgScope,
  actingIsRoot: boolean,
): boolean {
  // Acting at root already means the instance, so `all_orgs` adds nothing there.
  return orgScope === "all_orgs" && !actingIsRoot;
}

export async function auditCrossOrganizationRead(
  read: CrossOrganizationRead,
  logger?: FastifyBaseLogger,
): Promise<void> {
  await recordAudit(
    {
      actorId: read.actorId,
      action: AuditAction.CrossOrganizationRead,
      targetType: read.target?.type ?? AuditTargetType.Organization,
      targetId: read.target?.id ?? read.actingOrganizationId,
      // Actor, permission and scope — the three things AC3 names.
      metadata: {
        permission: read.permission,
        scope: "all_orgs",
        model: read.model,
        actingOrganizationId: read.actingOrganizationId,
        ...(read.target ? { organizationId: read.target.organizationId } : {}),
        ...(read.read ? { read: read.read } : {}),
      },
    },
    logger,
  );
}
